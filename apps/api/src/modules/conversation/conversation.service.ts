import type { Annotate } from "@/http/wide-event.ts"

import { env } from "@/config/env.ts"
import { PROBLEM_CODES } from "@/http/problem.ts"
import { isForeignKeyViolation } from "@/lib/pg-error.ts"
import * as agentService from "@/modules/agent/agent.service.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as embedService from "@/modules/embed/embed.service.ts"
import * as knowledgeBase from "@/modules/knowledge-base/knowledge-base.service.ts"
import * as mcp from "@/modules/mcp/mcp.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import * as usageService from "@/modules/usage/usage.service.ts"
import { z } from "zod"

import { createBlacklistFilter } from "./blacklist.ts"
import {
	ConversationNotFoundError,
	ConversationTooLongError,
	EmbedDisabledError,
	InvalidChatInputError,
	ProviderUnavailableError,
	SessionBusyError,
	SessionUnauthorizedError,
} from "./conversation.errors.ts"
import { createGenerationPoller } from "./conversation.poller.ts"
import * as repository from "./conversation.repository.ts"
import {
	GENERATION_ATTEMPT_ACTIVE_STATUSES,
	type GenerationAttemptOutcome,
	type GenerationAttemptStatus,
} from "./conversation.schema.ts"

export type { GenerationAttemptOutcome } from "./conversation.schema.ts"

const COMPLETED_PAIR_WIDTH = 2
const FRESH_PROMPT_MESSAGE_COUNT = 2
const MILLISECONDS_PER_SECOND = 1000
const MAX_HISTORY_ACCEPT_ATTEMPTS = 3
const USAGE_FINALIZATION_BATCH = 20
const USAGE_FINALIZATION_CONCURRENCY = 5
const RECOVERY_INTERVAL_MS = 5000
const OUTPUT_BATCH_SIZE = 1024
const OUTPUT_FLUSH_MS = 100
const UUID_SCHEMA = z.uuid({ version: "v4" })

type GenerationEvent =
	| { model: string; provider: aiProvider.AiProviderId; type: "start" }
	| { text: string; type: "text" }
	| {
			model: string
			outcome: "cancelled" | "completed" | "failed" | "interrupted"
			provider: aiProvider.AiProviderId
			type: "finish"
			usage: usageService.ProviderUsage
	  }

type PreparedOperation = {
	invoke(
		signal: AbortSignal,
		tools?: aiProvider.ToolBinding,
		onToolEvent?: (event: aiProvider.ToolEvent) => void,
	): AsyncIterable<GenerationEvent>
	model: string
	provider: aiProvider.AiProviderId
}

type Dependencies = {
	beforeAccept?: (attempt: number) => Promise<void>
	concurrencyLimit: number
	dailyLimit: number
	prepare: (input: {
		maxOutputTokens: number
		messages: Array<aiProvider.TextMessage>
		timeoutMs: number
	}) => Promise<PreparedOperation>
	maxInputCharacters: number
	maxOutputTokens: number
	timeoutMs: number
}

type ChatMessage = {
	createdAt: string
	id: string
	outcome: "blocked" | "cancelled" | "completed" | "failed" | "interrupted" | "streaming"
	role: "assistant" | "user"
	text: string
}

export type ChatEvent =
	| {
			version: 1
			assistantMessage: { createdAt: string; id: string }
			generationId: string
			requestId: string
			type: "accepted"
			userMessage: { createdAt: string; id: string }
	  }
	| { version: 1; assistantMessageId: string; text: string; type: "delta" }
	| { version: 1; outcome: "blocked" | "cancelled" | "completed" | "failed" | "interrupted"; type: "terminal" }
	| { version: 1; serverName: string; toolName: string; type: "tool-start" }
	| {
			version: 1
			outcome: "cancelled" | "completed" | "failed"
			serverName: string
			toolName: string
			type: "tool-end"
	  }
	| {
			version: 1
			error: { code: ChatErrorCode; newChatAvailable: boolean; retriable: boolean }
			outcome: "failed"
			type: "error"
	  }

type ChatErrorCode = "chat-context-limit" | "chat-input-incompatible" | "provider-error"

type DashboardSessionInput = { agentId: string; conversationId: string; operatorId: string }
type DashboardSendInput = DashboardSessionInput & { requestId: string; text: string }

type SendInput = {
	credential: string
	embedToken: string
	networkHash: string
	requestId: string
	text: string
}

function requireUuid(value: string, error: Error): string {
	if (!UUID_SCHEMA.safeParse(value).success) throw error
	return value
}

function isActiveStatus(
	status: GenerationAttemptStatus,
): status is (typeof GENERATION_ATTEMPT_ACTIVE_STATUSES)[number] {
	return GENERATION_ATTEMPT_ACTIVE_STATUSES.some((active) => active === status)
}

type StoredMessage = Awaited<ReturnType<typeof repository.listMessages>>[number]

function publicMessage(message: StoredMessage): ChatMessage {
	return {
		id: message.id,
		role: message.role,
		text: message.text,
		outcome: message.outcome,
		createdAt: message.createdAt.toISOString(),
	}
}

function isCompletedExchange(user: StoredMessage, assistant: StoredMessage): boolean {
	return user.outcome === "completed" && assistant.outcome === "completed"
}

function completedPrompt(systemPrompt: string, messages: Array<StoredMessage>, text: string) {
	const prompt: Array<aiProvider.TextMessage> = [{ role: "system", content: systemPrompt }]
	for (let index = 0; index < messages.length - 1; index += COMPLETED_PAIR_WIDTH) {
		const user = messages[index]
		const assistant = messages[index + 1]
		if (user?.role === "user" && assistant?.role === "assistant" && isCompletedExchange(user, assistant)) {
			prompt.push({ role: "user", content: user.text }, { role: "assistant", content: assistant.text })
		}
	}
	prompt.push({ role: "user", content: text })
	return prompt
}

function promptText(messages: Array<aiProvider.TextMessage>): string {
	return messages.map((message) => message.content).join("\n")
}

const DEFAULT_PUBLIC_ERROR: { code: ChatErrorCode; newChatAvailable: boolean; retriable: boolean } = {
	code: "provider-error",
	retriable: true,
	newChatAvailable: false,
}

type OutputStream = {
	readonly failed: boolean
	flush(): Promise<void>
	queue(text: string): Promise<void>
	stop(): void
}

function createOutputStream(input: {
	assistantMessageId: string
	controller: AbortController
	emit: (event: ChatEvent) => void
	generationAttemptId: string
	leaseToken: string
}): OutputStream {
	let buffered = ""
	let timer: ReturnType<typeof setTimeout> | undefined
	let flushing: Promise<void> | undefined
	let failed = false

	async function flush(): Promise<void> {
		if (flushing) {
			await flushing
			if (!buffered) return
		}
		clearTimeout(timer)
		timer = undefined
		if (!buffered || failed) return
		const text = buffered
		buffered = ""
		flushing = (async () => {
			if (!(await repository.appendOutput(input.generationAttemptId, input.leaseToken, text))) {
				failed = true
				input.controller.abort()
				return
			}
			input.emit({ version: 1, type: "delta", assistantMessageId: input.assistantMessageId, text })
		})()
		try {
			await flushing
		} finally {
			flushing = undefined
		}
	}

	function schedule(): void {
		if (failed || !buffered || timer) return
		timer = setTimeout(() => {
			void flush().catch(() => {
				failed = true
				input.controller.abort()
			})
		}, OUTPUT_FLUSH_MS)
	}

	async function queue(text: string): Promise<void> {
		if (!text || failed) return
		let offset = 0
		// Provider text order must survive batching.
		while (offset < text.length && !failed) {
			const length = Math.min(OUTPUT_BATCH_SIZE - buffered.length, text.length - offset)
			buffered += text.slice(offset, offset + length)
			offset += length
			if (buffered.length >= OUTPUT_BATCH_SIZE) await flush()
		}
		schedule()
	}

	return {
		flush,
		queue,
		stop(): void {
			clearTimeout(timer)
		},
		get failed(): boolean {
			return failed
		},
	}
}

async function retrieveContext(input: {
	agentId: string
	annotate: Annotate
	question: string
	signal: AbortSignal
	timeoutMs: number
}): Promise<Array<string>> {
	try {
		const chunks = await knowledgeBase.searchKnowledge(
			input.agentId,
			input.question,
			AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]),
		)
		input.annotate({ "rag.chunks": chunks.length, "rag.degraded": false })
		return chunks
	} catch (error) {
		if (input.signal.aborted) throw error
		input.annotate({ "rag.degraded": true })
		console.error("knowledge-base.retrieval.degraded", { agentId: input.agentId, error: String(error) })
		return []
	}
}

async function applyRetrievedContext(input: {
	annotate: Annotate
	baseMessages: Array<aiProvider.TextMessage>
	chunks: Array<string>
	initialOperation: PreparedOperation
	maxInputCharacters: number
	maxOutputTokens: number
	prepare: Dependencies["prepare"]
	question: string
	timeoutMs: number
}): Promise<{ messages: Array<aiProvider.TextMessage>; prepared: PreparedOperation }> {
	if (input.chunks.length === 0) return { messages: input.baseMessages, prepared: input.initialOperation }
	const question = `Use the context below only if relevant to the question, otherwise ignore it.\n${input.chunks.join("\n---\n")}\n\nQuestion: ${input.question}`
	const messages = [...input.baseMessages.slice(0, -1), { role: "user" as const, content: question }]
	const promptCharacters = Array.from(promptText(messages)).length
	input.annotate({ "chat.prompt_characters": promptCharacters })
	if (promptCharacters > input.maxInputCharacters) {
		throw new aiProvider.ProviderContextLimitError("Retrieved context exceeds the input limit")
	}
	const prepared = await input.prepare({
		messages,
		maxOutputTokens: input.maxOutputTokens,
		timeoutMs: input.timeoutMs,
	})
	return { messages, prepared }
}

async function openGenerationTools(
	agentId: string,
	signal: AbortSignal,
	annotate: Annotate,
): Promise<mcp.OpenTools | undefined> {
	try {
		const connection = await mcp.openTools(agentId, signal)
		annotate({ "mcp.servers_degraded": connection.degradedServers })
		return connection
	} catch (error) {
		console.error("mcp.tools.degraded", { agentId, error: String(error) })
		return undefined
	}
}

function finalizeStreamOutcome(
	outcome: GenerationAttemptOutcome,
	aborted: boolean,
	terminalObserved: boolean,
): GenerationAttemptOutcome {
	if (aborted && outcome !== "blocked" && !terminalObserved) return "cancelled"
	return outcome
}

function outputFailureOutcome(outcome: GenerationAttemptOutcome, failed: boolean): GenerationAttemptOutcome {
	return failed && outcome !== "blocked" ? "failed" : outcome
}

function failedOutcome(
	current: GenerationAttemptOutcome,
	aborted: boolean,
	terminalObserved: boolean,
): GenerationAttemptOutcome {
	if (terminalObserved) return current
	return aborted ? "cancelled" : "failed"
}

function publicFailure(
	error: unknown,
	messageCount: number,
): { code: ChatErrorCode; newChatAvailable: boolean; retriable: boolean } {
	if (!(error instanceof aiProvider.ProviderContextLimitError)) return DEFAULT_PUBLIC_ERROR
	if (messageCount > FRESH_PROMPT_MESSAGE_COUNT) {
		return { code: "chat-context-limit", retriable: false, newChatAvailable: true }
	}
	return { code: "chat-input-incompatible", retriable: false, newChatAvailable: false }
}

type StreamedGeneration = {
	model: string
	outcome: GenerationAttemptOutcome
	outputText: string
	provider: aiProvider.AiProviderId
	terminalObserved: boolean
	usage: usageService.ProviderUsage | undefined
}

async function streamGeneration(input: {
	accepted: repository.AcceptedGenerationAttempt
	connection: mcp.OpenTools | undefined
	controller: AbortController
	emit: (event: ChatEvent) => void
	filter: ReturnType<typeof createBlacklistFilter>
	output: OutputStream
	prepared: PreparedOperation
	state: StreamedGeneration
}): Promise<void> {
	const state = input.state
	const inFlight = new Map<string, { serverName: string; toolName: string }>()
	try {
		for await (const event of input.prepared.invoke(input.controller.signal, input.connection, (toolEvent) => {
			// Parallel calls to the same tool share a name; only the call id tells them apart.
			const key = toolEvent.toolCallId
			if (toolEvent.type === "tool-start") {
				inFlight.set(key, toolEvent.identity)
				input.emit({ version: 1, type: "tool-start", ...toolEvent.identity })
			} else {
				inFlight.delete(key)
				input.emit({ version: 1, type: "tool-end", ...toolEvent.identity, outcome: toolEvent.outcome })
			}
		})) {
			if (event.type === "start") {
				state.provider = event.provider
				state.model = event.model
				await repository.setAttribution(
					input.accepted.generationAttempt.id,
					input.accepted.generationAttempt.leaseToken,
					state.provider,
					state.model,
				)
			} else if (event.type === "text") {
				state.outputText += event.text
				const result = input.filter.push(event.text)
				if (result.blocked) {
					state.outcome = "blocked"
					input.controller.abort()
					break
				}
				await input.output.queue(result.text)
			} else {
				const abortPrecededTerminal = input.controller.signal.aborted
				state.provider = event.provider
				state.model = event.model
				state.usage = event.usage
				state.outcome = abortPrecededTerminal ? "cancelled" : event.outcome
				state.terminalObserved = true
				break
			}
		}
	} finally {
		// An abort never reaches the provider's own callback, so unresolved calls close here.
		for (const identity of inFlight.values()) {
			input.emit({ version: 1, type: "tool-end", ...identity, outcome: "cancelled" })
		}
		inFlight.clear()
	}
	state.outcome = finalizeStreamOutcome(state.outcome, input.controller.signal.aborted, state.terminalObserved)
}

async function recordFinalizedUsage(generationAttemptId: string): Promise<void> {
	const [pending] = await repository.listPendingUsageFinalizations(1, generationAttemptId)
	if (pending) await recordPendingUsage(pending)
}

function emitCompletion(
	emit: (event: ChatEvent) => void,
	outcome: GenerationAttemptOutcome,
	publicError: { code: ChatErrorCode; newChatAvailable: boolean; retriable: boolean },
): void {
	if (outcome === "failed") emit({ version: 1, type: "error", outcome, error: publicError })
	else emit({ version: 1, type: "terminal", outcome })
}

async function finalizeGeneration(input: {
	accepted: repository.AcceptedGenerationAttempt
	annotate: Annotate
	emit: (event: ChatEvent) => void
	messages: Array<aiProvider.TextMessage>
	model: string
	outcome: GenerationAttemptOutcome
	outputText: string
	provider: aiProvider.AiProviderId
	providerInvoked: boolean
	providerUsage: usageService.ProviderUsage | undefined
	publicError: { code: ChatErrorCode; newChatAvailable: boolean; retriable: boolean }
}): Promise<void> {
	const normalized = input.providerInvoked
		? usageService.normalizeUsage({
				inputText: promptText(input.messages),
				outputText: input.outputText,
				usage: input.providerUsage,
			})
		: { inputTokens: 0, outputTokens: 0 }
	input.annotate({
		"gen_ai.provider.name": input.provider,
		"gen_ai.response.model": input.model,
		"gen_ai.usage.input_tokens": normalized.inputTokens,
		"gen_ai.usage.output_tokens": normalized.outputTokens,
	})
	try {
		const staged = await repository.stageFinalization({
			generationAttemptId: input.accepted.generationAttempt.id,
			leaseToken: input.accepted.generationAttempt.leaseToken,
			provider: input.provider,
			model: input.model,
			outcome: input.outcome,
			...normalized,
		})
		if (!staged) {
			input.annotate({ "chat.lease_lost": true })
			return
		}
		await recordFinalizedUsage(input.accepted.generationAttempt.id)
		emitCompletion(input.emit, input.outcome, input.publicError)
	} catch (error) {
		console.error("conversation.finalization.failed", {
			generationAttemptId: input.accepted.generationAttempt.id,
			error: error instanceof Error ? error.message : error,
		})
		input.emit({ version: 1, type: "error", outcome: "failed", error: input.publicError })
	}
}

async function recordPendingUsage(pending: repository.PendingUsageFinalization): Promise<void> {
	const normalized =
		pending.inputTokens === null || pending.outputTokens === null
			? {
					inputTokens: pending.estimatedInputTokens,
					outputTokens: usageService.estimateTokens(pending.assistantText),
				}
			: { inputTokens: pending.inputTokens, outputTokens: pending.outputTokens }
	if (pending.inputTokens === null || pending.outputTokens === null) {
		await repository.stageRecoveredUsageCandidate(
			pending.generationAttemptId,
			pending.outcome,
			normalized.inputTokens,
			normalized.outputTokens,
		)
	}
	try {
		await usageService.recordUsage({
			generationAttemptId: pending.generationAttemptId,
			agentId: pending.agentId,
			conversationId: pending.conversationId,
			provider: pending.provider,
			model: pending.model,
			outcome: pending.outcome,
			...normalized,
		})
	} catch (error) {
		if (isForeignKeyViolation(error)) return
		throw error
	}
	await repository.markUsageRecorded({
		generationAttemptId: pending.generationAttemptId,
		outcome: pending.outcome,
		...normalized,
	})
}

async function authenticate(credential: string): Promise<repository.ConversationContext> {
	const session = await repository.findConversationById(
		requireUuid(credential, new SessionUnauthorizedError("A valid session credential is required")),
	)
	if (!session) throw new SessionUnauthorizedError("Session is invalid or revoked")
	return session
}

async function findMatchingSession(
	conversationId: string,
	embed: { accessVersion: number; id: string },
): Promise<repository.ConversationContext | undefined> {
	const session = await repository.findConversationById(conversationId)
	if (session && (session.embedId !== embed.id || session.embedAccessVersion !== embed.accessVersion)) {
		throw new SessionUnauthorizedError("Session does not belong to this embed")
	}
	return session
}

async function requireDashboardConversation(input: DashboardSessionInput): Promise<string> {
	await roles.requireAgentPermission(input.operatorId, input.agentId, roles.AgentPermission.AgentManage)
	const found = await repository.findDashboardConversation(input)
	if (!found) throw new ConversationNotFoundError()
	return found.conversationId
}

export function createConversationService(dependencies: Dependencies) {
	const poller = createGenerationPoller()
	let lastRecovery = -Infinity
	let recovering: Promise<void> | undefined
	async function recoverUsage(): Promise<void> {
		if (recovering) return recovering
		if (performance.now() - lastRecovery < RECOVERY_INTERVAL_MS) return
		recovering = (async () => {
			await repository.pruneDailyCounters()
			const pending = await repository.listPendingUsageFinalizations(USAGE_FINALIZATION_BATCH)
			// Finalize one bounded group at a time to limit database load.
			for (let offset = 0; offset < pending.length; offset += USAGE_FINALIZATION_CONCURRENCY) {
				await Promise.all(pending.slice(offset, offset + USAGE_FINALIZATION_CONCURRENCY).map(recordPendingUsage))
			}
			lastRecovery = performance.now()
		})()
		try {
			await recovering
		} finally {
			recovering = undefined
		}
	}

	async function run(
		accepted: repository.AcceptedGenerationAttempt,
		agent: agentService.Agent,
		baseMessages: Array<aiProvider.TextMessage>,
		initialOperation: PreparedOperation,
		emit: (event: ChatEvent) => void,
		annotate: Annotate,
	): Promise<void> {
		const { generationAttempt, assistantMessage } = accepted
		if (!(await repository.markRunning(generationAttempt.id, generationAttempt.leaseToken))) {
			annotate({ "chat.lease_lost": true })
			return
		}
		const controller = new AbortController()
		poller.register(generationAttempt.id, generationAttempt.leaseToken, controller)
		const filter = createBlacklistFilter(agent.wordBlacklist)
		const output = createOutputStream({
			assistantMessageId: assistantMessage.id,
			controller,
			emit,
			generationAttemptId: generationAttempt.id,
			leaseToken: generationAttempt.leaseToken,
		})
		let messages = baseMessages
		let prepared = initialOperation
		const stream: StreamedGeneration = {
			outcome: "failed",
			provider: prepared.provider,
			model: prepared.model,
			usage: undefined,
			outputText: "",
			terminalObserved: false,
		}
		let providerInvoked = false
		let publicError = DEFAULT_PUBLIC_ERROR
		// Resolves here because abort exists here. Prepare retries would orphan earlier spawns.
		let connection: mcp.OpenTools | undefined
		try {
			controller.signal.throwIfAborted()
			const chunks = await retrieveContext({
				agentId: agent.id,
				annotate,
				question: accepted.userMessage.text,
				signal: controller.signal,
				timeoutMs: dependencies.timeoutMs,
			})
			controller.signal.throwIfAborted()
			const applied = await applyRetrievedContext({
				annotate,
				baseMessages,
				chunks,
				initialOperation,
				maxInputCharacters: dependencies.maxInputCharacters,
				maxOutputTokens: dependencies.maxOutputTokens,
				prepare: dependencies.prepare,
				question: accepted.userMessage.text,
				timeoutMs: dependencies.timeoutMs,
			})
			messages = applied.messages
			prepared = applied.prepared
			stream.provider = prepared.provider
			stream.model = prepared.model
			connection = await openGenerationTools(agent.id, controller.signal, annotate)
			controller.signal.throwIfAborted()
			if (
				!(await repository.setAttribution(
					generationAttempt.id,
					generationAttempt.leaseToken,
					stream.provider,
					stream.model,
					true,
					usageService.estimateTokens(promptText(messages)),
				))
			) {
				annotate({ "chat.lease_lost": true })
				return
			}
			providerInvoked = true
			await streamGeneration({
				accepted,
				connection,
				controller,
				emit,
				filter,
				output,
				prepared,
				state: stream,
			})
		} catch (error) {
			stream.outcome = failedOutcome(stream.outcome, controller.signal.aborted, stream.terminalObserved)
			publicError = publicFailure(error, messages.length)
		} finally {
			output.stop()
			try {
				if (stream.outcome !== "blocked") await output.queue(filter.finish())
				await output.flush()
			} finally {
				poller.unregister(generationAttempt.id)
				await connection?.close()
			}
		}
		stream.outcome = outputFailureOutcome(stream.outcome, output.failed)
		await finalizeGeneration({
			accepted,
			annotate,
			emit,
			messages,
			model: stream.model,
			outcome: stream.outcome,
			outputText: stream.outputText,
			provider: stream.provider,
			providerInvoked,
			providerUsage: stream.usage,
			publicError,
		})
	}

	function startGeneration(
		accepted: repository.AcceptedGenerationAttempt,
		agent: agentService.Agent,
		messages: Array<aiProvider.TextMessage>,
		prepared: PreparedOperation,
		emit: (event: ChatEvent) => void,
		annotate: Annotate,
	): Promise<void> {
		return accepted.duplicate ? Promise.resolve() : run(accepted, agent, messages, prepared, emit, annotate)
	}

	type Admission =
		| { origin: "embed"; embedAccessVersion: number; embedId: string; networkHash: string }
		| { origin: "dashboard"; operatorId: string }

	async function acceptAndStart(
		input: {
			admission: Admission
			agent: agentService.Agent
			conversationId: string
			existing: boolean
			requestId: string
			text: string
		},
		emit: (event: ChatEvent) => void,
		annotate: Annotate,
	) {
		const { agent } = input
		async function preparePrompt() {
			const history = input.existing
				? await repository.getHistorySnapshot(input.conversationId)
				: { messages: [], revision: 0, latestCompletedMessageId: null }
			const systemPrompt = agentService.composeSystemPrompt(agent.systemPrompt)
			const messages = completedPrompt(systemPrompt, history.messages, input.text)
			const promptContent = promptText(messages)
			const promptCharacters = Array.from(promptContent).length
			annotate({ "chat.prompt_characters": promptCharacters })
			if (promptCharacters > dependencies.maxInputCharacters) throw new ConversationTooLongError()
			return { history, messages, promptContent }
		}
		async function prepareAndAccept(attempt: number): Promise<{
			accepted: repository.AcceptedGenerationAttempt
			messages: Array<aiProvider.TextMessage>
			prepared: PreparedOperation
		}> {
			const { history, messages, promptContent } = await preparePrompt()
			let prepared: PreparedOperation
			try {
				prepared = await dependencies.prepare({
					messages,
					maxOutputTokens: dependencies.maxOutputTokens,
					timeoutMs: dependencies.timeoutMs,
				})
			} catch (error) {
				console.error("conversation.provider.unavailable", { agentId: agent.id, error })
				throw new ProviderUnavailableError("The configured text provider is unavailable", { cause: error })
			}
			await dependencies.beforeAccept?.(attempt)
			const base = {
				agentId: agent.id,
				conversationId: input.conversationId,
				requestId: input.requestId,
				historyRevision: history.revision,
				historyTailId: history.latestCompletedMessageId,
				estimatedInputTokens: usageService.estimateTokens(promptContent),
				messageText: input.text,
				concurrencyLimit: dependencies.concurrencyLimit,
			}
			try {
				const accepted = await repository.acceptGenerationAttempt(
					input.admission.origin === "embed"
						? { ...base, ...input.admission, dailyLimit: dependencies.dailyLimit }
						: { ...base, ...input.admission },
				)
				return { accepted, messages, prepared }
			} catch (error) {
				if (error instanceof repository.StaleHistoryRepositoryError) {
					if (attempt + 1 < MAX_HISTORY_ACCEPT_ATTEMPTS) return prepareAndAccept(attempt + 1)
					throw new SessionBusyError("Conversation history changed repeatedly")
				}
				throw error
			}
		}
		const { accepted, messages, prepared } = await prepareAndAccept(0)
		const acceptedEvent: ChatEvent = {
			version: 1,
			type: "accepted",
			requestId: input.requestId,
			generationId: accepted.generationAttempt.id,
			userMessage: { id: accepted.userMessage.id, createdAt: accepted.userMessage.createdAt.toISOString() },
			assistantMessage: {
				id: accepted.assistantMessage.id,
				createdAt: accepted.assistantMessage.createdAt.toISOString(),
			},
		}
		annotate({ "chat.duplicate": accepted.duplicate })
		emit(acceptedEvent)
		if (accepted.duplicate && !isActiveStatus(accepted.generationAttempt.status)) {
			emit({ version: 1, type: "terminal", outcome: accepted.generationAttempt.status })
		}
		const done = startGeneration(accepted, agent, messages, prepared, emit, annotate)
		return { ...acceptedEvent, duplicate: accepted.duplicate, done }
	}

	function requireWithinInputBound(text: string): void {
		if (Array.from(text).length > dependencies.maxInputCharacters) throw new ConversationTooLongError()
	}

	return {
		async send(input: SendInput, emit: (event: ChatEvent) => void = () => {}, annotate: Annotate = () => {}) {
			await recoverUsage()
			if (!input.text) throw new InvalidChatInputError("Message text is required")
			requireUuid(input.requestId, new InvalidChatInputError("Request ID is invalid"))
			annotate({ "chat.request_id": input.requestId })
			const currentEmbed = await embedService.getEmbedByToken(input.embedToken)
			if (currentEmbed.isDisabled) throw new EmbedDisabledError()
			requireWithinInputBound(input.text)
			const conversationId = requireUuid(
				input.credential,
				new SessionUnauthorizedError("A valid session credential is required"),
			)
			const session = await findMatchingSession(conversationId, currentEmbed)
			annotate({ "chat.new_conversation": !session })
			annotate({ "agent.id": currentEmbed.agentId, "embed.id": currentEmbed.id })
			return acceptAndStart(
				{
					admission: {
						origin: "embed",
						embedId: currentEmbed.id,
						embedAccessVersion: currentEmbed.accessVersion,
						networkHash: input.networkHash,
					},
					agent: await agentService.getAgent(currentEmbed.agentId),
					conversationId,
					existing: Boolean(session),
					requestId: input.requestId,
					text: input.text,
				},
				emit,
				annotate,
			)
		},

		/** Operator test chat: same generation pipeline, authorized by the operator instead of an embed. */
		async sendFromDashboard(
			input: DashboardSendInput,
			emit: (event: ChatEvent) => void = () => {},
			annotate: Annotate = () => {},
		) {
			await recoverUsage()
			if (!input.text) throw new InvalidChatInputError("Message text is required")
			requireUuid(input.requestId, new InvalidChatInputError("Request ID is invalid"))
			const conversationId = requireUuid(input.conversationId, new InvalidChatInputError("Conversation ID is invalid"))
			annotate({ "chat.request_id": input.requestId, "agent.id": input.agentId })
			requireWithinInputBound(input.text)
			await roles.requireAgentPermission(input.operatorId, input.agentId, roles.AgentPermission.AgentManage)
			const agent = await agentService.getAgent(input.agentId)
			const session = await repository.findDashboardConversation({ ...input, conversationId })
			annotate({ "chat.new_conversation": !session })
			return acceptAndStart(
				{
					admission: { origin: "dashboard", operatorId: input.operatorId },
					agent,
					conversationId,
					existing: Boolean(session),
					requestId: input.requestId,
					text: input.text,
				},
				emit,
				annotate,
			)
		},

		async getDashboardSession(input: DashboardSessionInput) {
			await repository.recoverExpiredGenerationAttempts()
			await recoverUsage()
			const conversationId = await requireDashboardConversation(input)
			return {
				messages: (await repository.listMessages(conversationId)).map(publicMessage),
				activeGeneration: await repository.getActiveGenerationAttempt(conversationId),
			}
		},

		async cancelFromDashboard(input: DashboardSessionInput & { generationId?: string }): Promise<void> {
			const conversationId = await requireDashboardConversation(input)
			const matched = await repository.requestCancellation(conversationId, input.generationId)
			for (const id of matched) poller.abort(id)
		},

		async getSession(credential: string) {
			await repository.recoverExpiredGenerationAttempts()
			await recoverUsage()
			const session = await authenticate(credential)
			return {
				messages: (await repository.listMessages(session.conversationId)).map(publicMessage),
				activeGeneration: await repository.getActiveGenerationAttempt(session.conversationId),
			}
		},

		async cancel(credential: string, generationId?: string): Promise<void> {
			const session = await authenticate(credential)
			const matched = await repository.requestCancellation(session.conversationId, generationId)
			for (const id of matched) poller.abort(id)
		},
	}
}

export {
	getActiveConversationCountsByAgent,
	getDailyConversationCountsByAgent,
	getDailyMessageCountsByAgent,
} from "./conversation.repository.ts"

let defaultService: ReturnType<typeof createConversationService> | undefined

export function getConversationService() {
	return (defaultService ??= createConversationService({
		dailyLimit: env.TALQO_CHAT_DAILY_MESSAGE_LIMIT,
		concurrencyLimit: env.TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP,
		maxInputCharacters: env.TALQO_CHAT_MAX_INPUT_CHARACTERS,
		maxOutputTokens: env.TALQO_CHAT_MAX_OUTPUT_TOKENS,
		timeoutMs: env.TALQO_CHAT_GENERATION_TIMEOUT_SECONDS * MILLISECONDS_PER_SECOND,
		prepare: (input) => aiProvider.prepareTextOperation(input),
	}))
}

export const CONVERSATION_PAGE_SIZE = 25
export const CONVERSATION_PAGE_MAX = 10_000
export const CONVERSATION_AGENT_FILTER_MAX = 100
const CONVERSATION_PREVIEW_LENGTH = 160

type ConversationSummary = {
	agentId: string
	id: string
	messageCount: number
	preview: string | null
	startedAt: string
}

export type ConversationPage = {
	conversations: Array<ConversationSummary>
	page: number
	pageSize: number
	total: number
}

export type ConversationTranscript = {
	agentId: string
	id: string
	messages: Array<ChatMessage>
	startedAt: string
}

export async function listConversations(
	filter: { agentId?: Array<string>; page: number },
	actorId: string,
): Promise<ConversationPage> {
	const scope = await roles.requireAgentScope(actorId, roles.AgentPermission.ConversationsRead)
	let agentIds: Array<string> | undefined = scope === "all" ? undefined : scope
	if (filter.agentId) {
		agentIds = scope === "all" ? filter.agentId : filter.agentId.filter((id) => scope.includes(id))
	}
	const { rows, total } = await repository.listConversations({
		agentIds,
		limit: CONVERSATION_PAGE_SIZE,
		offset: (filter.page - 1) * CONVERSATION_PAGE_SIZE,
		previewLength: CONVERSATION_PREVIEW_LENGTH,
	})
	return {
		conversations: rows.map((row) => ({
			id: row.referenceId,
			agentId: row.agentId,
			messageCount: row.messageCount,
			preview: row.preview,
			startedAt: row.createdAt.toISOString(),
		})),
		page: filter.page,
		pageSize: CONVERSATION_PAGE_SIZE,
		total,
	}
}

export async function getConversationTranscript(referenceId: string, actorId: string): Promise<ConversationTranscript> {
	await repository.recoverExpiredGenerationAttempts()
	const found = await repository.findConversationByReference(referenceId)
	if (!found) throw new ConversationNotFoundError()
	await roles.requireAgentPermission(
		actorId,
		found.agentId,
		roles.AgentPermission.ConversationsRead,
		PROBLEM_CODES.CONVERSATION_NOT_FOUND,
	)
	return {
		id: found.referenceId,
		agentId: found.agentId,
		startedAt: found.createdAt.toISOString(),
		messages: (await repository.listMessages(found.id)).map(publicMessage),
	}
}
