import type { Annotate } from "@/http/wide-event.ts"
import type { createCredentialVault } from "@/lib/credential-vault.ts"
import type { LanguageModelV4 } from "@ai-sdk/provider"

import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import * as usage from "@/modules/usage/usage.service.ts"
import { embed as aiEmbed, generateText, type ModelMessage, streamText as aiStreamText, type ToolSet } from "ai"

import type {
	CreateConnectionInput,
	DiscoverModelsInput,
	ModelDraft,
	SaveConfigurationInput,
	UpdateConnectionInput,
} from "./ai-provider.contract.ts"
import type * as repositoryModule from "./ai-provider.repository.ts"
import type { ModelSelection, StoredConfiguration, StoredConnection } from "./ai-provider.types.ts"

import { createAdmission } from "./ai-provider.admission.ts"
import { validateConnection } from "./ai-provider.configuration.ts"
import {
	discoverModels as discoverProviderModels,
	type DiscoveryRequest,
	ModelDiscoveryError,
} from "./ai-provider.discovery.ts"
import {
	admittedEmbeddingModel,
	admittedTextModel,
	isProviderAuthenticationError,
	isProviderContextLimit,
	isRetryableProviderError,
	reasoningOptions,
} from "./ai-provider.inference.ts"
import { createProviderModel } from "./ai-provider.models.ts"
import { getProviderDefinition, PROVIDER_DEFINITIONS } from "./ai-provider.registry.ts"
import { type UsageRecorder, UsageRecordingError } from "./ai-provider.usage.ts"

export type { UsageAttribution } from "@/modules/usage/usage.service.ts"

export type { AiProviderId } from "./ai-provider.registry.ts"
type ToolIdentity = { serverName: string; toolName: string; source?: "client" | "mcp" }
export type ToolEvent =
	| { identity: ToolIdentity; toolCallId: string; toolName: string; input: unknown; type: "tool-start" }
	| {
			identity: ToolIdentity
			outcome: "completed" | "failed"
			toolCallId: string
			output?: unknown
			errorText?: string
			type: "tool-end"
	  }
export type ToolBinding = { names: Map<string, ToolIdentity>; tools: ToolSet }
type PrepareTextOperationInput = {
	maxOutputTokens: number
	messages: Array<ModelMessage>
	sessionId: string
	timeoutMs: number
}
type PrepareBackgroundTextOperationInput = { role: "text" | "smallText"; timeoutMs: number }
type BackgroundTextInput = Pick<PrepareTextOperationInput, "messages" | "maxOutputTokens">

type Repository = Pick<
	typeof repositoryModule,
	| "find"
	| "save"
	| "listConnections"
	| "findConnection"
	| "createConnection"
	| "upsertConnection"
	| "updateConnection"
	| "removeConnection"
>
const EMBEDDING_TIMEOUT_MS = 30_000
const DISCOVERY_TIMEOUT_MS = 10_000
const TEST_TIMEOUT_MS = 20_000
const TEST_OUTPUT_TOKENS = 32
const MAX_TOOL_STEPS = 5
const MAX_PAGE_TOOL_STEPS = 64
type Vault = ReturnType<typeof createCredentialVault>
type ServiceDependencies = {
	discover(input: DiscoveryRequest): Promise<Array<string>>
	repository: Repository
	vault: Vault
	usage?: UsageRecorder
}
class InvalidConfigurationError extends ApiError {
	constructor(message = "Invalid AI configuration", options?: ErrorOptions) {
		super(PROBLEM_CODES.INVALID_AI_PROVIDER_CONFIGURATION, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
class RevisionConflictError extends ApiError {
	constructor(message = "AI configuration changed. Reload and try again.") {
		super(PROBLEM_CODES.CONFIGURATION_CONFLICT, HTTP_STATUS.CONFLICT, message)
	}
}
export class UnusableConfigurationError extends Error {}
export class ProviderContextLimitError extends Error {}
export class ProviderRequestError extends UnusableConfigurationError {
	constructor(
		message: string,
		readonly retryable: boolean,
		readonly authentication = false,
	) {
		super(message)
	}
}

function redact(connection: StoredConnection) {
	const { credentials, ...publicConnection } = connection
	return { ...publicConnection, hasCredentials: credentials !== null }
}

function embeddingKey(connection: StoredConnection, selection: ModelSelection) {
	return JSON.stringify([
		connection.providerId,
		selection.modelId,
		Object.entries(connection.settings).toSorted(([a], [b]) => a.localeCompare(b)),
	])
}

function effectiveIdentity(connection: StoredConnection, selection: ModelSelection) {
	return new Bun.CryptoHasher("sha256")
		.update(
			JSON.stringify([
				connection.id,
				connection.providerId,
				connection.authMode,
				Object.entries(connection.settings).toSorted(([a], [b]) => a.localeCompare(b)),
				connection.credentials,
				selection.modelId,
				selection.reasoningEffort,
			]),
		)
		.digest("hex")
}

function operationSignal(signal: AbortSignal | undefined, timeoutMs: number) {
	const timeout = AbortSignal.timeout(timeoutMs)
	return signal ? AbortSignal.any([signal, timeout]) : timeout
}
function configuredModel<T>(message: string, build: () => T): T {
	try {
		return build()
	} catch (error) {
		throw new UnusableConfigurationError(message, { cause: error })
	}
}
function providerRequestFailure(error: unknown, signal: AbortSignal, message: string): unknown {
	if (error instanceof UsageRecordingError) return new ProviderRequestError(error.message, false)
	if (signal.aborted) return signal.reason
	if (isProviderContextLimit(error)) return new ProviderContextLimitError("Provider context limit exceeded")
	return new ProviderRequestError(message, isRetryableProviderError(error), isProviderAuthenticationError(error))
}

function draftFailureOutcome(signal: AbortSignal, callerSignal?: AbortSignal): "rejected" | "timeout" | "cancelled" {
	if (callerSignal?.aborted) return "cancelled"
	if (signal.aborted) return "timeout"
	return "rejected"
}

function splitInstructions(messages: Array<ModelMessage>) {
	const [first, ...rest] = messages
	return first?.role === "system" ? { instructions: first.content, messages: rest } : { messages }
}

/** MCP servers answer failures inside a successful result envelope. */
function isErrorOutput(output: unknown) {
	return output !== null && typeof output === "object" && (output as { isError?: unknown }).isError === true
}

export function createAiProviderService(dependencies: ServiceDependencies) {
	const { repository, vault } = dependencies
	const admission = createAdmission()
	const recorder = dependencies.usage ?? usage
	function usageContext(attribution: usage.UsageAttribution, connection: StoredConnection, model: string) {
		return { attribution, recorder, provider: connection.providerId, model, pending: [] as Array<Promise<void>> }
	}
	const revisions = new Map<string, number>()

	function configureAdmission(connection: StoredConnection) {
		if ((revisions.get(connection.id) ?? 0) > connection.revision) return
		revisions.set(connection.id, connection.revision)
		admission.update(connection.id, connection.concurrencyLimit)
	}

	async function connectionFor(id: string) {
		const connection = await repository.findConnection(id)
		if (!connection) throw new InvalidConfigurationError("The selected provider is no longer available")
		configureAdmission(connection)
		return connection
	}

	function credentialsFor(connection: StoredConnection) {
		if (connection.authMode === "static" && !connection.credentials)
			throw new InvalidConfigurationError("Provider credentials must be entered again")
		if (!connection.credentials) return undefined
		try {
			return vault.decrypt(connection.credentials, { connectionId: connection.id, providerId: connection.providerId })
		} catch (error) {
			throw new InvalidConfigurationError("Provider credentials must be entered again", { cause: error })
		}
	}

	async function resolve(selection: ModelSelection | null, role: "text" | "embedding") {
		if (!selection) throw new UnusableConfigurationError("AI model configuration is missing")
		const connection = await connectionFor(selection.connectionId)
		if (!getProviderDefinition(connection.providerId).roles.includes(role))
			throw new InvalidConfigurationError("Provider does not support this model selection")
		return { connection, selection, credentials: credentialsFor(connection) }
	}

	function storeConnection(
		input: CreateConnectionInput,
		existing?: StoredConnection,
		id = existing?.id ?? crypto.randomUUID(),
	): StoredConnection {
		try {
			validateConnection(input, existing)
		} catch (error) {
			throw new InvalidConfigurationError(error instanceof Error ? error.message : undefined)
		}
		return {
			id,
			name: input.name,
			providerId: input.providerId,
			authMode: input.authMode,
			settings: input.settings,
			credentials: connectionCredentials(input, id, existing),
			concurrencyLimit: input.concurrencyLimit,
			revision: existing?.revision ?? 1,
		}
	}

	function connectionCredentials(input: CreateConnectionInput, id: string, existing?: StoredConnection) {
		if (input.authMode !== "static") return null
		if (input.credentials) return vault.encrypt(input.credentials, { connectionId: id, providerId: input.providerId })
		return existing?.credentials ?? null
	}

	async function validateDraft(input: ModelDraft) {
		for (const role of ["text", "embedding", "smallText"] as const) {
			const selection = input[role]
			if (!selection) continue
			const connection = await connectionFor(selection.connectionId)
			if (!getProviderDefinition(connection.providerId).roles.includes(role === "embedding" ? "embedding" : "text"))
				throw new InvalidConfigurationError("Provider does not support this model selection")
		}
	}

	async function configuration() {
		const stored = await repository.find()
		let health: "configured" | "unconfigured" | "unusable" =
			stored.text && stored.embedding ? "configured" : "unconfigured"
		if (health === "configured") {
			try {
				await resolve(stored.text, "text")
				await resolve(stored.embedding, "embedding")
			} catch {
				health = "unusable"
			}
		}
		return { ...stored, health }
	}

	async function preparedEmbedding(
		selection: ModelSelection | null,
		options?: { timeoutMs?: number; background?: boolean },
	) {
		const { connection, credentials, selection: selected } = await resolve(selection, "embedding")
		const model = configuredModel("AI embedding configuration is unusable", () =>
			createProviderModel({ ...connection, modelId: selected.modelId, credentials, role: "embedding" }),
		)
		async function embed(text: string, attribution: usage.UsageAttribution, signal?: AbortSignal) {
			const deadline = operationSignal(signal, options?.timeoutMs ?? EMBEDDING_TIMEOUT_MS)
			const releaseOperation = admission.retain(connection.id)
			try {
				const result = await aiEmbed({
					model: admittedEmbeddingModel(model, {
						admission,
						connectionId: connection.id,
						signal: deadline,
						background: options?.background,
						usage: usageContext(attribution, connection, selected.modelId),
					}),
					value: text,
					maxRetries: 2,
					abortSignal: deadline,
				})
				return result.embedding
			} catch (error) {
				throw providerRequestFailure(error, deadline, "Embedding request failed")
			} finally {
				releaseOperation()
			}
		}
		return {
			key: embeddingKey(connection, selected),
			identity: effectiveIdentity(connection, selected),
			provider: connection.providerId,
			model: selected.modelId,
			embed,
		}
	}

	async function preparedBackgroundText(stored: StoredConfiguration, options: PrepareBackgroundTextOperationInput) {
		const selected = options.role === "smallText" ? (stored.smallText ?? stored.text) : stored.text
		const { connection, credentials, selection } = await resolve(selected, "text")
		const model = configuredModel("AI text configuration is unusable", () =>
			createProviderModel({
				...connection,
				credentials,
				modelId: selection.modelId,
				role: "text",
			}),
		)
		return {
			key: effectiveIdentity(connection, selection),
			provider: connection.providerId,
			model: selection.modelId,
			async generate(input: BackgroundTextInput, attribution: usage.UsageAttribution, callerSignal?: AbortSignal) {
				const signal = operationSignal(callerSignal, options.timeoutMs)
				const releaseOperation = admission.retain(connection.id)
				try {
					const result = await generateText({
						model: admittedTextModel(model, {
							admission,
							connectionId: connection.id,
							signal,
							background: true,
							usage: usageContext(attribution, connection, selection.modelId),
						}),
						...splitInstructions(input.messages),
						...reasoningOptions(connection.providerId, selection.reasoningEffort),
						maxOutputTokens: input.maxOutputTokens,
						maxRetries: 2,
						abortSignal: signal,
					})
					return {
						text: result.text,
						usage: result.usage,
						finishReason: result.finishReason,
						provider: connection.providerId,
						model: selection.modelId,
					}
				} catch (error) {
					throw providerRequestFailure(error, signal, "Text generation failed")
				} finally {
					releaseOperation()
				}
			},
		}
	}

	async function* invokeText(
		model: LanguageModelV4,
		connection: StoredConnection,
		selection: ModelSelection,
		input: PrepareTextOperationInput,
		callerSignal: AbortSignal,
		attribution: usage.UsageAttribution,
		tools?: ToolBinding,
		onToolEvent?: (event: ToolEvent) => void | Promise<void>,
	) {
		const cancelled = new AbortController()
		const signal = operationSignal(AbortSignal.any([callerSignal, cancelled.signal]), input.timeoutMs)
		const releaseOperation = admission.retain(connection.id)
		const persistedCalls = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
		const accounting = usageContext(attribution, connection, selection.modelId)
		const completedCalls = new Set<string>()
		function callPersistence(id: string) {
			let pending = persistedCalls.get(id)
			if (!pending) {
				pending = Promise.withResolvers<void>()
				void pending.promise.catch(() => undefined)
				persistedCalls.set(id, pending)
			}
			return pending
		}
		const abort = () => {
			for (const pending of persistedCalls.values()) pending.reject(new Error("Tool execution aborted"))
		}
		const identity = (name: string) => tools?.names.get(name) ?? { serverName: "", toolName: name }
		async function recordToolCall(part: { input: unknown; toolCallId: string; toolName: string }) {
			await onToolEvent?.({
				type: "tool-start",
				identity: identity(part.toolName),
				toolCallId: part.toolCallId,
				toolName: part.toolName,
				input: part.input,
			})
			callPersistence(part.toolCallId).resolve()
		}
		async function recordToolError(part: { toolCallId: string; toolName: string }) {
			if (completedCalls.has(part.toolCallId)) return
			// Claim before awaiting so the execution callback cannot emit a second end for this call.
			completedCalls.add(part.toolCallId)
			await onToolEvent?.({
				type: "tool-end",
				identity: identity(part.toolName),
				toolCallId: part.toolCallId,
				outcome: "failed",
				errorText: "Tool execution failed",
			})
		}
		async function* streamParts(stream: ReturnType<typeof aiStreamText>) {
			for await (const part of stream.fullStream) {
				if (part.type === "text-delta") yield { type: "text" as const, text: part.text }
				else if (part.type === "start-step") yield { type: "step-start" as const }
				else if (part.type === "tool-call") await recordToolCall(part)
				else if (part.type === "tool-error") await recordToolError(part)
				else if (part.type === "error") throw part.error
			}
		}
		signal.addEventListener("abort", abort, { once: true })
		let result: ReturnType<typeof aiStreamText> | undefined
		try {
			result = aiStreamText({
				model: admittedTextModel(model, {
					admission,
					connectionId: connection.id,
					signal,
					usage: accounting,
				}),
				...splitInstructions(input.messages),
				...reasoningOptions(connection.providerId, selection.reasoningEffort),
				maxOutputTokens: input.maxOutputTokens,
				maxRetries: 2,
				streamRetries: 0,
				abortSignal: signal,
				stopWhen: ({ steps }) => {
					const usedPage = steps.some((step) =>
						step.toolCalls.some((call) => {
							const entry = tools?.names.get(call.toolName)
							return entry?.source === "client" && entry.toolName === "talqo_page"
						}),
					)
					return steps.length >= (usedPage ? MAX_PAGE_TOOL_STEPS : MAX_TOOL_STEPS)
				},
				onError: () => undefined,
				...(tools && { tools: tools.tools }),
				onAbort: abort,
				onToolExecutionStart: async ({ toolCall }) => {
					// Execution can run ahead of fullStream; wait for the ordered call to become durable.
					signal.throwIfAborted()
					await callPersistence(toolCall.toolCallId).promise
				},
				onToolExecutionEnd: async ({ toolCall, toolOutput }) => {
					if (completedCalls.has(toolCall.toolCallId)) return
					// Claim before awaiting so the stream callback cannot emit a second end for this call.
					completedCalls.add(toolCall.toolCallId)
					await onToolEvent?.({
						type: "tool-end",
						identity: identity(toolCall.toolName),
						toolCallId: toolCall.toolCallId,
						outcome: toolOutput.type === "tool-result" && !isErrorOutput(toolOutput.output) ? "completed" : "failed",
						...(toolOutput.type === "tool-result"
							? { output: toolOutput.output }
							: { errorText: "Tool execution failed" }),
					})
				},
			})
			yield* streamParts(result)
			signal.throwIfAborted()
			const providerUsage = await result.usage
			const outcome = (await result.finishReason) === "interrupted" ? ("interrupted" as const) : ("completed" as const)
			yield {
				type: "finish" as const,
				outcome,
				usage: providerUsage,
				provider: connection.providerId,
				model: selection.modelId,
			}
		} catch (error) {
			if (callerSignal.aborted) {
				yield {
					type: "finish" as const,
					outcome: "cancelled" as const,
					usage: {},
					provider: connection.providerId,
					model: selection.modelId,
				}
				return
			}
			if (isProviderContextLimit(error)) throw new ProviderContextLimitError("Provider context limit exceeded")
			throw new UnusableConfigurationError("Text generation failed")
		} finally {
			signal.removeEventListener("abort", abort)
			abort()
			cancelled.abort()
			if (result) void Promise.resolve(result.usage).catch(() => undefined)
			releaseOperation()
			await Promise.all(accounting.pending)
		}
	}

	async function testDraftText(selection: ModelSelection, signal: AbortSignal) {
		const { connection, credentials } = await resolve(selection, "text")
		const model = createProviderModel({
			...connection,
			credentials,
			modelId: selection.modelId,
			role: "text",
		})
		const releaseOperation = admission.retain(connection.id)
		try {
			await generateText({
				model: admittedTextModel(model, {
					admission,
					connectionId: connection.id,
					signal,
					usage: usageContext({ purpose: "configuration" }, connection, selection.modelId),
				}),
				prompt: "Reply OK.",
				maxOutputTokens: TEST_OUTPUT_TOKENS,
				maxRetries: 2,
				abortSignal: signal,
				...reasoningOptions(connection.providerId, selection.reasoningEffort),
			})
		} finally {
			releaseOperation()
		}
	}

	async function testDraftEmbedding(selection: ModelSelection, signal: AbortSignal) {
		const operation = await preparedEmbedding(selection, { timeoutMs: TEST_TIMEOUT_MS })
		await operation.embed("Configuration test", { purpose: "configuration" }, signal)
	}

	async function testDraftRole(
		role: "text" | "embedding" | "smallText",
		selection: ModelSelection,
		signal: AbortSignal,
		callerSignal?: AbortSignal,
	): Promise<"success" | "rejected" | "timeout" | "cancelled"> {
		if (callerSignal?.aborted) return "cancelled"
		if (signal.aborted) return "timeout"
		try {
			if (role === "embedding") await testDraftEmbedding(selection, signal)
			else await testDraftText(selection, signal)
			return "success"
		} catch {
			return draftFailureOutcome(signal, callerSignal)
		}
	}

	return {
		getProviders() {
			return PROVIDER_DEFINITIONS.map((provider) => ({
				id: provider.id,
				discovery: provider.discovery,
				roles: [...provider.roles],
				authModes: [...provider.authModes],
				settingFields: [...provider.settingFields],
				requiredSettingFields: [...provider.requiredSettingFields],
				credentialFields: [...provider.credentialFields],
				requiredCredentialFields: [...provider.requiredCredentialFields],
			}))
		},
		async listConnections() {
			return (await repository.listConnections()).map(redact)
		},
		async createConnection(input: CreateConnectionInput) {
			const saved = await repository.createConnection(storeConnection(input))
			configureAdmission(saved)
			return redact(saved)
		},
		async ensureConnection(input: CreateConnectionInput, id: string) {
			const saved = await repository.upsertConnection(storeConnection(input, undefined, id))
			configureAdmission(saved)
			return redact(saved)
		},
		async updateConnection(id: string, input: UpdateConnectionInput) {
			const existing = await connectionFor(id)
			if (existing.revision !== input.expectedRevision) throw new RevisionConflictError()
			const saved = await repository.updateConnection(storeConnection(input, existing), input.expectedRevision)
			if (!saved) throw new RevisionConflictError()
			configureAdmission(saved)
			return redact(saved)
		},
		async removeConnection(id: string, expectedRevision: number) {
			const result = await repository.removeConnection(id, expectedRevision)
			if (result.references)
				throw new InvalidConfigurationError(
					`Reassign and save these model selections first: ${result.references.join(", ")}`,
				)
			if (!result.deleted) throw new RevisionConflictError()
			const configured = new Set((await repository.listConnections()).map(({ id: connectionId }) => connectionId))
			admission.prune(configured)
			revisions.delete(id)
			return { deleted: true as const }
		},
		getConfiguration: configuration,
		async canGenerateText() {
			try {
				await resolve((await repository.find()).text, "text")
				return true
			} catch {
				return false
			}
		},
		async saveConfiguration(input: SaveConfigurationInput, annotate: Annotate = () => {}) {
			await validateDraft(input)
			const existing = await repository.find()
			const nextEmbedding = await connectionFor(input.embedding.connectionId)
			let changed = !existing.embedding
			if (existing.embedding) {
				const oldEmbedding = await connectionFor(existing.embedding.connectionId)
				changed = embeddingKey(oldEmbedding, existing.embedding) !== embeddingKey(nextEmbedding, input.embedding)
			}
			const saved = await repository.save(
				{ revision: input.expectedRevision, text: input.text, embedding: input.embedding, smallText: input.smallText },
				input.expectedRevision,
			)
			if (!saved) throw new RevisionConflictError()
			annotate({ "ai.embedding.changed": changed })
			return configuration()
		},
		async discoverModels(input: DiscoverModelsInput) {
			const connection = await connectionFor(input.connectionId)
			const signal = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)
			let release: () => void
			try {
				release = await admission.acquire(connection.id, signal)
			} catch (error) {
				if (!signal.aborted) throw error
				throw new ModelDiscoveryError("unreachable", "Model discovery timed out", { cause: error })
			}
			try {
				const models = await dependencies.discover({ ...connection, credentials: credentialsFor(connection), signal })
				return { models, revision: connection.revision }
			} finally {
				release()
			}
		},
		async testConfiguration(input: ModelDraft, callerSignal?: AbortSignal) {
			await validateDraft(input)
			const signal = operationSignal(callerSignal, TEST_TIMEOUT_MS)
			const results: Array<{
				role: "text" | "embedding" | "smallText"
				outcome: "success" | "rejected" | "timeout" | "cancelled"
			}> = []
			for (const role of ["text", "embedding", "smallText"] as const) {
				const selection = input[role]
				if (!selection) continue
				results.push({ role, outcome: await testDraftRole(role, selection, signal, callerSignal) })
			}
			return { results }
		},
		async prepareEmbeddingOperation(options?: { timeoutMs?: number; background?: boolean }) {
			const stored = await repository.find()
			try {
				return await preparedEmbedding(stored.embedding, options)
			} catch (error) {
				if (error instanceof InvalidConfigurationError)
					throw new UnusableConfigurationError("AI embedding configuration is unusable", { cause: error })
				throw error
			}
		},
		async prepareBackgroundTextOperation(options: PrepareBackgroundTextOperationInput) {
			const stored = await repository.find()
			try {
				return await preparedBackgroundText(stored, options)
			} catch (error) {
				if (error instanceof InvalidConfigurationError)
					throw new UnusableConfigurationError("AI text configuration is unusable", { cause: error })
				throw error
			}
		},
		async prepareTextOperation(input: PrepareTextOperationInput) {
			const stored = await repository.find()
			try {
				const { connection, credentials, selection } = await resolve(stored.text, "text")
				const model = configuredModel("AI text configuration is unusable", () =>
					createProviderModel({
						...connection,
						credentials,
						modelId: selection.modelId,
						role: "text",
						sessionId: input.sessionId,
					}),
				)
				return {
					provider: connection.providerId,
					model: selection.modelId,
					invoke: (
						signal: AbortSignal,
						attribution: usage.UsageAttribution,
						tools?: ToolBinding,
						onToolEvent?: (event: ToolEvent) => void | Promise<void>,
					) => invokeText(model, connection, selection, input, signal, attribution, tools, onToolEvent),
				}
			} catch (error) {
				if (error instanceof InvalidConfigurationError)
					throw new UnusableConfigurationError("AI text configuration is unusable", { cause: error })
				throw error
			}
		},
	}
}

let defaultServicePromise: Promise<ReturnType<typeof createAiProviderService>> | undefined
async function getDefaultService() {
	defaultServicePromise ??= Promise.all([
		import("@/config/env.ts"),
		import("./ai-provider.repository.ts"),
		import("@/lib/credential-vault.ts"),
	]).then(([{ env }, repository, { createCredentialVault }]) =>
		createAiProviderService({
			discover: discoverProviderModels,
			repository,
			vault: createCredentialVault(env.APP_SECRET, "talqo:ai-provider-credentials:v1"),
		}),
	)
	return defaultServicePromise
}
export async function getProviders() {
	return (await getDefaultService()).getProviders()
}
export async function listConnections() {
	return (await getDefaultService()).listConnections()
}
export async function createConnection(input: CreateConnectionInput) {
	return (await getDefaultService()).createConnection(input)
}
export async function ensureConnection(input: CreateConnectionInput, id: string) {
	return (await getDefaultService()).ensureConnection(input, id)
}
export async function updateConnection(id: string, input: UpdateConnectionInput) {
	return (await getDefaultService()).updateConnection(id, input)
}
export async function removeConnection(id: string, revision: number) {
	return (await getDefaultService()).removeConnection(id, revision)
}
export async function getConfiguration() {
	return (await getDefaultService()).getConfiguration()
}
export async function saveConfiguration(input: SaveConfigurationInput, annotate?: Annotate) {
	return (await getDefaultService()).saveConfiguration(input, annotate)
}
export async function canGenerateText() {
	return (await getDefaultService()).canGenerateText()
}
export async function discoverModels(input: DiscoverModelsInput) {
	return (await getDefaultService()).discoverModels(input)
}
export async function testConfiguration(input: ModelDraft, signal?: AbortSignal) {
	return (await getDefaultService()).testConfiguration(input, signal)
}
export async function prepareTextOperation(input: PrepareTextOperationInput) {
	return (await getDefaultService()).prepareTextOperation(input)
}
export async function prepareEmbeddingOperation(options?: { timeoutMs?: number; background?: boolean }) {
	return (await getDefaultService()).prepareEmbeddingOperation(options)
}
export async function prepareBackgroundTextOperation(options: PrepareBackgroundTextOperationInput) {
	return (await getDefaultService()).prepareBackgroundTextOperation(options)
}
