import { db } from "@/db/client.ts"
import { embed } from "@/modules/embed/embed.schema.ts"
import {
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	getTableColumns,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	or,
	sql,
} from "drizzle-orm"

import {
	ConcurrentGenerationLimitError,
	DailyAllowanceExceededError,
	EmbedDisabledError,
	RequestConflictError,
	SessionBusyError,
	SessionUnauthorizedError,
} from "./conversation.errors.ts"
import { type MessagePart, messageText, unfinishedToolOutcome } from "./conversation.messages.ts"
import {
	conversation,
	conversationDailyCounter,
	GENERATION_ATTEMPT_ACTIVE_STATUSES,
	generationAttempt,
	type GenerationAttemptOutcome,
	message,
} from "./conversation.schema.ts"

type StoredMessage = typeof message.$inferSelect & { text: string; requestId?: string }

function withText(row: typeof message.$inferSelect): StoredMessage {
	return { ...row, text: messageText(row.parts) }
}

const textProjection = sql<string>`(SELECT coalesce(string_agg(p->>'text', '' ORDER BY n), '') FROM jsonb_array_elements(${message.parts}) WITH ORDINALITY AS content(p, n) WHERE p->>'type' = 'text')`

function finalizedParts(outcome: GenerationAttemptOutcome) {
	const toolOutcome = unfinishedToolOutcome(outcome)
	return sql`(SELECT coalesce(jsonb_agg(CASE WHEN p->>'type' = 'dynamic-tool' AND p->>'state' = 'input-available' THEN p || jsonb_build_object('state', 'output-error', 'errorText', 'Tool execution did not finish', 'toolMetadata', (p->'toolMetadata') || jsonb_build_object('outcome', ${toolOutcome}::text)) ELSE p END ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(${message.parts}) WITH ORDINALITY AS content(p,n))`
}

const LEASE_MS = 15_000
const DAILY_COUNTER_PRUNE_BATCH_SIZE = 1000
const ANALYSIS_SOURCE_BATCH_SIZE = 20
const DATABASE_NOW = sql`now()`
const DATABASE_DAY = sql<string>`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
const DATABASE_LEASE_EXPIRY = sql`now() + ${LEASE_MS} * interval '1 millisecond'`

function activeUnexpired() {
	return and(
		inArray(generationAttempt.status, GENERATION_ATTEMPT_ACTIVE_STATUSES),
		gt(generationAttempt.leaseExpiresAt, DATABASE_NOW),
	)
}

function leaseOwned(generationAttemptId: string, leaseToken: string) {
	return and(
		eq(generationAttempt.id, generationAttemptId),
		eq(generationAttempt.leaseToken, leaseToken),
		gt(generationAttempt.leaseExpiresAt, DATABASE_NOW),
	)
}

export type ConversationContext = {
	agentId: string
	conversationId: string
	embedAccessVersion: number
	embedId: string
}

export type AcceptedGenerationAttempt = {
	assistantMessage: StoredMessage
	generationAttempt: typeof generationAttempt.$inferSelect
	duplicate: boolean
	userMessage: StoredMessage
}

// Control-flow signal for the acceptance retry loop, not mapped to an HTTP response.
export class StaleHistoryRepositoryError extends Error {}

type HistorySnapshot = {
	latestCompletedMessageId: string | null
	messages: Array<StoredMessage>
	revision: number
}

export type PendingUsageFinalization = {
	agentId: string
	assistantText: string
	generationAttemptId: string
	conversationId: string
	estimatedInputTokens: number
	inputTokens: number | null
	model: string
	outcome: NonNullable<typeof generationAttempt.$inferSelect.finalOutcome>
	outputTokens: number | null
	provider: string
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

type AcceptanceInput = {
	agentId: string
	dailyLimit: number
	conversationId: string
	embedAccessVersion: number
	embedId: string
	estimatedInputTokens: number
	messageText: string
	networkHash: string
	requestId: string
	historyRevision: number
	historyTailId: string | null
	concurrencyLimit: number
	clientManifestFingerprint?: string
}

async function acquireAcceptanceLocks(tx: Transaction, identityKey: string, networkKey: string): Promise<void> {
	// The numeric prefixes lock identity before network so concurrent requests share one order.
	for (const key of [`1:${identityKey}`, `2:${networkKey}`]) {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
	}
}

export async function findConversationById(conversationId: string): Promise<ConversationContext | undefined> {
	const [row] = await db
		.select({
			conversationId: conversation.id,
			embedId: conversation.embedId,
			embedAccessVersion: conversation.embedAccessVersion,
			agentId: conversation.agentId,
		})
		.from(conversation)
		.innerJoin(embed, and(eq(embed.id, conversation.embedId), eq(embed.accessVersion, conversation.embedAccessVersion)))
		.where(eq(conversation.id, conversationId))
		.limit(1)
	if (!row || !row.embedId) return undefined
	return { ...row, embedId: row.embedId }
}

export async function listMessages(conversationId: string): Promise<Array<StoredMessage>> {
	const rows = await db
		.select({ ...getTableColumns(message), requestId: generationAttempt.requestId })
		.from(message)
		.innerJoin(generationAttempt, eq(generationAttempt.id, message.generationAttemptId))
		.where(eq(message.conversationId, conversationId))
		.orderBy(asc(message.createdAt), asc(message.id))
	return rows.map(withText)
}

export async function getHistorySnapshot(conversationId: string): Promise<HistorySnapshot> {
	return db.transaction(async (tx) => {
		const [state] = await tx
			.select({ revision: conversation.revision, latestCompletedMessageId: conversation.latestCompletedMessageId })
			.from(conversation)
			.where(eq(conversation.id, conversationId))
			.limit(1)
		if (!state) throw new Error("Conversation not found")
		const messages = await tx
			.select()
			.from(message)
			.where(eq(message.conversationId, conversationId))
			.orderBy(asc(message.createdAt), asc(message.id))
		return { ...state, messages: messages.map(withText) }
	})
}

export async function captureAnalysisSource(
	input: { agentId: string; from: Date | null; until: Date; limit: number },
	visit: (batch: {
		conversations: Array<Pick<typeof conversation.$inferSelect, "id" | "referenceId">>
		messages: Array<Pick<typeof message.$inferSelect, "conversationId" | "id" | "role" | "outcome"> & { text: string }>
	}) => Promise<void>,
) {
	return db.transaction(
		async (tx) => {
			const [clock] = await tx.execute<{ cutoff: string }>(sql`SELECT transaction_timestamp()::text AS cutoff`)
			if (!clock) throw new Error("Source snapshot timestamp unavailable")
			const selected = await tx
				.select({ id: conversation.id, referenceId: conversation.referenceId })
				.from(conversation)
				.where(
					and(
						eq(conversation.agentId, input.agentId),
						input.from ? gte(conversation.createdAt, input.from) : undefined,
						lte(conversation.createdAt, input.until),
					),
				)
				.orderBy(sql`random()`)
				.limit(input.limit)
			for (let offset = 0; offset < selected.length; offset += ANALYSIS_SOURCE_BATCH_SIZE) {
				const conversations = selected.slice(offset, offset + ANALYSIS_SOURCE_BATCH_SIZE)
				const messages = await tx
					.select({
						conversationId: message.conversationId,
						id: message.id,
						role: message.role,
						text: textProjection,
						outcome: message.outcome,
					})
					.from(message)
					.where(
						inArray(
							message.conversationId,
							conversations.map(({ id }) => id),
						),
					)
					.orderBy(asc(message.conversationId), asc(message.createdAt), asc(message.id))
				await visit({ conversations, messages })
			}
			return new Date(clock.cutoff)
		},
		{ isolationLevel: "repeatable read", accessMode: "read only" },
	)
}

async function interruptExpiredGenerationAttempts(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	condition?: ReturnType<typeof or>,
): Promise<void> {
	const expired = await tx
		.update(generationAttempt)
		.set({
			status: "interrupted",
			finalOutcome: sql`CASE WHEN ${generationAttempt.providerInvoked} THEN 'interrupted'::generation_attempt_final_outcome ELSE NULL END`,
			updatedAt: DATABASE_NOW,
		})
		.where(
			and(
				inArray(generationAttempt.status, GENERATION_ATTEMPT_ACTIVE_STATUSES),
				lt(generationAttempt.leaseExpiresAt, DATABASE_NOW),
				condition,
			),
		)
		.returning({ id: generationAttempt.id })
	if (expired.length === 0) return
	await tx
		.update(message)
		.set({ outcome: "interrupted", parts: finalizedParts("interrupted"), updatedAt: DATABASE_NOW })
		.where(
			and(
				inArray(
					message.generationAttemptId,
					expired.map((expiredGenerationAttempt) => expiredGenerationAttempt.id),
				),
				eq(message.role, "assistant"),
			),
		)
}

async function lockValidEmbed(tx: Transaction, input: AcceptanceInput): Promise<void> {
	const [validEmbed] = await tx
		.select({ id: embed.id, isDisabled: embed.isDisabled })
		.from(embed)
		.where(
			and(
				eq(embed.id, input.embedId),
				eq(embed.accessVersion, input.embedAccessVersion),
				eq(embed.agentId, input.agentId),
			),
		)
		.for("update")
		.limit(1)
	if (!validEmbed) throw new SessionUnauthorizedError()
	// Row-locked check: a disable racing acceptance either lands first here or after it.
	if (validEmbed.isDisabled) throw new EmbedDisabledError()
}

async function ensureConversation(tx: Transaction, input: AcceptanceInput): Promise<void> {
	const [existingConversation] = await tx
		.select()
		.from(conversation)
		.where(eq(conversation.id, input.conversationId))
		.limit(1)
	if (existingConversation) {
		if (
			existingConversation.embedId !== input.embedId ||
			existingConversation.embedAccessVersion !== input.embedAccessVersion
		) {
			throw new SessionUnauthorizedError()
		}
		return
	}
	await tx.insert(conversation).values({
		id: input.conversationId,
		agentId: input.agentId,
		embedId: input.embedId,
		embedAccessVersion: input.embedAccessVersion,
	})
}

function findMessagePair(messages: Array<typeof message.$inferSelect>): {
	assistantMessage: typeof message.$inferSelect
	userMessage: typeof message.$inferSelect
} {
	const userMessage = messages.find((storedMessage) => storedMessage.role === "user")
	const assistantMessage = messages.find((storedMessage) => storedMessage.role === "assistant")
	if (!userMessage || !assistantMessage) throw new Error("acceptGenerationAttempt: accepted pair incomplete")
	return { userMessage, assistantMessage }
}

async function findAcceptedDuplicate(
	tx: Transaction,
	input: AcceptanceInput,
): Promise<AcceptedGenerationAttempt | undefined> {
	const [duplicate] = await tx
		.select()
		.from(generationAttempt)
		.where(
			and(eq(generationAttempt.conversationId, input.conversationId), eq(generationAttempt.requestId, input.requestId)),
		)
		.limit(1)
	if (!duplicate) return undefined
	const { userMessage, assistantMessage } = findMessagePair(
		await tx.select().from(message).where(eq(message.generationAttemptId, duplicate.id)),
	)
	if (
		messageText(userMessage.parts) !== input.messageText ||
		duplicate.clientManifestFingerprint !== (input.clientManifestFingerprint ?? null)
	)
		throw new RequestConflictError()
	return {
		generationAttempt: duplicate,
		userMessage: withText(userMessage),
		assistantMessage: withText(assistantMessage),
		duplicate: true,
	}
}

async function assertHistoryCurrent(tx: Transaction, input: AcceptanceInput): Promise<void> {
	const [historyState] = await tx
		.select({ revision: conversation.revision, latestCompletedMessageId: conversation.latestCompletedMessageId })
		.from(conversation)
		.where(eq(conversation.id, input.conversationId))
		.limit(1)
	if (
		!historyState ||
		historyState.revision !== input.historyRevision ||
		historyState.latestCompletedMessageId !== input.historyTailId
	) {
		throw new StaleHistoryRepositoryError()
	}
}

async function conversationActiveCount(tx: Transaction, conversationId: string): Promise<number> {
	const [row] = await tx
		.select({ value: count() })
		.from(generationAttempt)
		.where(and(eq(generationAttempt.conversationId, conversationId), activeUnexpired()))
	return row?.value ?? 0
}

async function networkActiveCount(tx: Transaction, input: AcceptanceInput): Promise<number> {
	const [row] = await tx
		.select({ value: count() })
		.from(generationAttempt)
		.innerJoin(conversation, eq(conversation.id, generationAttempt.conversationId))
		.where(
			and(
				eq(conversation.agentId, input.agentId),
				eq(generationAttempt.networkHash, input.networkHash),
				activeUnexpired(),
			),
		)
	return row?.value ?? 0
}

async function reserveDailyAllowance(tx: Transaction, input: AcceptanceInput): Promise<void> {
	const [counter] = await tx
		.insert(conversationDailyCounter)
		.values({ agentId: input.agentId, networkHash: input.networkHash, day: DATABASE_DAY, count: 1 })
		.onConflictDoUpdate({
			target: [conversationDailyCounter.agentId, conversationDailyCounter.networkHash, conversationDailyCounter.day],
			set: { count: sql`${conversationDailyCounter.count} + 1`, updatedAt: DATABASE_NOW },
			setWhere: lt(conversationDailyCounter.count, input.dailyLimit),
		})
		.returning()
	if (!counter) throw new DailyAllowanceExceededError()
}

async function insertAcceptedGeneration(tx: Transaction, input: AcceptanceInput): Promise<AcceptedGenerationAttempt> {
	const generationAttemptId = crypto.randomUUID()
	const leaseToken = crypto.randomUUID()
	const [generationAttemptRow] = await tx
		.insert(generationAttempt)
		.values({
			id: generationAttemptId,
			conversationId: input.conversationId,
			requestId: input.requestId,
			clientManifestFingerprint: input.clientManifestFingerprint,
			estimatedInputTokens: input.estimatedInputTokens,
			networkHash: input.networkHash,
			leaseToken,
			leaseExpiresAt: DATABASE_LEASE_EXPIRY,
		})
		.returning()
	if (!generationAttemptRow) throw new Error("acceptGenerationAttempt: insert returned no row")
	const [userMessage, assistantMessage] = await tx
		.insert(message)
		.values([
			{
				id: crypto.randomUUID(),
				conversationId: input.conversationId,
				generationAttemptId,
				role: "user",
				parts: [{ type: "text", text: input.messageText }],
				outcome: "completed",
				createdAt: DATABASE_NOW,
			},
			{
				id: crypto.randomUUID(),
				conversationId: input.conversationId,
				generationAttemptId,
				role: "assistant",
				parts: [],
				outcome: "streaming",
				createdAt: sql`now() + interval '1 millisecond'`,
			},
		])
		.returning()
	if (!userMessage || !assistantMessage) throw new Error("acceptGenerationAttempt: insert returned no row")
	return {
		generationAttempt: generationAttemptRow,
		userMessage: withText(userMessage),
		assistantMessage: withText(assistantMessage),
		duplicate: false,
	}
}

async function assertAdmission(tx: Transaction, input: AcceptanceInput): Promise<void> {
	if ((await conversationActiveCount(tx, input.conversationId)) > 0) throw new SessionBusyError()
	if ((await networkActiveCount(tx, input)) >= input.concurrencyLimit) throw new ConcurrentGenerationLimitError()
	await reserveDailyAllowance(tx, input)
}

export async function acceptGenerationAttempt(input: AcceptanceInput): Promise<AcceptedGenerationAttempt> {
	return db.transaction(async (tx) => {
		await acquireAcceptanceLocks(
			tx,
			`conversation:${input.conversationId}`,
			`network:${input.agentId}:${input.networkHash}`,
		)
		await lockValidEmbed(tx, input)
		await ensureConversation(tx, input)
		await interruptExpiredGenerationAttempts(
			tx,
			or(
				eq(generationAttempt.conversationId, input.conversationId),
				and(
					eq(generationAttempt.networkHash, input.networkHash),
					sql`EXISTS (SELECT 1 FROM ${conversation} c WHERE c.id = ${generationAttempt.conversationId} AND c.agent_id = ${input.agentId})`,
				),
			),
		)
		const duplicate = await findAcceptedDuplicate(tx, input)
		if (duplicate) return duplicate
		await assertHistoryCurrent(tx, input)
		await assertAdmission(tx, input)
		return insertAcceptedGeneration(tx, input)
	})
}

export async function markRunning(generationAttemptId: string, leaseToken: string): Promise<boolean> {
	const rows = await db
		.update(generationAttempt)
		.set({ status: "running", updatedAt: DATABASE_NOW })
		.where(and(leaseOwned(generationAttemptId, leaseToken), eq(generationAttempt.status, "accepted")))
		.returning({ id: generationAttempt.id })
	return rows.length === 1
}

export async function appendOutput(
	generationAttemptId: string,
	leaseToken: string,
	text: string,
	index: number,
): Promise<boolean> {
	return writeParts(
		generationAttemptId,
		leaseToken,
		sql`jsonb_set(${message.parts}, ARRAY[${index}::text, 'text'], to_jsonb((${message.parts}->${index}::integer->>'text') || ${text}))`,
	)
}

export async function putPart(
	generationAttemptId: string,
	leaseToken: string,
	index: number,
	part: MessagePart,
): Promise<boolean> {
	return writeParts(
		generationAttemptId,
		leaseToken,
		sql`jsonb_set(${message.parts}, ARRAY[${index}::text], ${JSON.stringify(part)}::jsonb)`,
	)
}

async function writeParts(
	generationAttemptId: string,
	leaseToken: string,
	parts: ReturnType<typeof sql>,
): Promise<boolean> {
	const rows = await db
		.update(message)
		.set({ parts, updatedAt: DATABASE_NOW })
		.where(
			and(
				eq(message.generationAttemptId, generationAttemptId),
				eq(message.role, "assistant"),
				sql`EXISTS (SELECT 1 FROM ${generationAttempt} a WHERE a.id = ${generationAttemptId} AND a.lease_token = ${leaseToken} AND a.status = 'running' AND a.lease_expires_at > now())`,
			),
		)
		.returning({ id: message.id })
	return rows.length === 1
}

export async function setAttribution(
	generationAttemptId: string,
	leaseToken: string,
	provider: string,
	model: string,
	markInvoked = false,
	estimatedInputTokens?: number,
): Promise<boolean> {
	const rows = await db
		.update(generationAttempt)
		.set({
			provider,
			model,
			...(markInvoked ? { providerInvoked: true } : {}),
			...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
			updatedAt: DATABASE_NOW,
		})
		.where(and(leaseOwned(generationAttemptId, leaseToken), eq(generationAttempt.status, "running")))
		.returning({ id: generationAttempt.id })
	return rows.length === 1
}

export async function pollRunningAttempts(
	owned: Array<{ id: string; leaseToken: string }>,
	renewLease: boolean,
): Promise<Array<{ id: string; cancelled: boolean }>> {
	if (owned.length === 0) return []
	const matches = sql`(${generationAttempt.id}, ${generationAttempt.leaseToken}) IN (${sql.join(
		owned.map(({ id, leaseToken }) => sql`(${id}, ${leaseToken})`),
		sql`, `,
	)})`
	const condition = and(
		matches,
		eq(generationAttempt.status, "running"),
		gt(generationAttempt.leaseExpiresAt, DATABASE_NOW),
	)
	const fields = { id: generationAttempt.id, cancelledAt: generationAttempt.cancellationRequestedAt }
	const rows = renewLease
		? await db
				.update(generationAttempt)
				.set({ leaseExpiresAt: DATABASE_LEASE_EXPIRY, updatedAt: DATABASE_NOW })
				.where(condition)
				.returning(fields)
		: await db.select(fields).from(generationAttempt).where(condition)
	return rows.map((row) => ({ id: row.id, cancelled: row.cancelledAt !== null }))
}

export async function stageFinalization(input: {
	generationAttemptId: string
	inputTokens: number
	leaseToken: string
	model: string
	outcome: GenerationAttemptOutcome
	outputTokens: number
	provider: string
}): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [generationAttemptContext] = await tx
			.select({ conversationId: generationAttempt.conversationId })
			.from(generationAttempt)
			.where(eq(generationAttempt.id, input.generationAttemptId))
			.limit(1)
		if (!generationAttemptContext) return false
		await tx.execute(
			sql`SELECT pg_advisory_xact_lock(hashtextextended(${`1:conversation:${generationAttemptContext.conversationId}`}, 0))`,
		)
		const rows = await tx
			.update(generationAttempt)
			.set({
				status: input.outcome,
				finalOutcome: input.outcome,
				provider: input.provider,
				model: input.model,
				usageInputTokens: input.inputTokens,
				usageOutputTokens: input.outputTokens,
				updatedAt: DATABASE_NOW,
			})
			.where(and(leaseOwned(input.generationAttemptId, input.leaseToken), eq(generationAttempt.status, "running")))
			.returning({ conversationId: generationAttempt.conversationId })
		const finalized = rows[0]
		if (!finalized) return false
		const [assistant] = await tx
			.update(message)
			.set({ outcome: input.outcome, parts: finalizedParts(input.outcome), updatedAt: DATABASE_NOW })
			.where(and(eq(message.generationAttemptId, input.generationAttemptId), eq(message.role, "assistant")))
			.returning({ id: message.id })
		if (!assistant) throw new Error("Assistant message missing during finalization")
		if (input.outcome === "completed") {
			await tx
				.update(conversation)
				.set({
					revision: sql`${conversation.revision} + 1`,
					latestCompletedMessageId: assistant.id,
				})
				.where(eq(conversation.id, finalized.conversationId))
		}
		return true
	})
}

export async function listPendingUsageFinalizations(
	limit: number,
	id?: string,
): Promise<Array<PendingUsageFinalization>> {
	const rows = await db
		.select({
			generationAttemptId: generationAttempt.id,
			conversationId: generationAttempt.conversationId,
			agentId: conversation.agentId,
			estimatedInputTokens: generationAttempt.estimatedInputTokens,
			assistantText: sql<string>`CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(${message.parts}) p WHERE p->>'type' = 'dynamic-tool') THEN ${message.parts}::text ELSE ${textProjection} END`,
			provider: sql<string>`coalesce(${generationAttempt.provider}, 'unknown')`,
			model: sql<string>`coalesce(${generationAttempt.model}, 'unknown')`,
			outcome: generationAttempt.finalOutcome,
			inputTokens: generationAttempt.usageInputTokens,
			outputTokens: generationAttempt.usageOutputTokens,
		})
		.from(generationAttempt)
		.innerJoin(conversation, eq(conversation.id, generationAttempt.conversationId))
		.innerJoin(message, and(eq(message.generationAttemptId, generationAttempt.id), eq(message.role, "assistant")))
		.where(
			and(
				eq(generationAttempt.providerInvoked, true),
				isNotNull(generationAttempt.finalOutcome),
				isNull(generationAttempt.usageRecordedAt),
				id ? eq(generationAttempt.id, id) : undefined,
			),
		)
		.orderBy(asc(generationAttempt.id))
		.limit(limit)
	return rows.map((row): PendingUsageFinalization => {
		// The query filters null outcomes; this keeps the row type honest if that filter changes.
		if (row.outcome === null) throw new Error(`Generation attempt ${row.generationAttemptId} has no outcome`)
		return {
			agentId: row.agentId,
			assistantText: row.assistantText,
			conversationId: row.conversationId,
			estimatedInputTokens: row.estimatedInputTokens,
			generationAttemptId: row.generationAttemptId,
			inputTokens: row.inputTokens,
			model: row.model,
			outcome: row.outcome,
			outputTokens: row.outputTokens,
			provider: row.provider,
		}
	})
}

export async function stageRecoveredUsageCandidate(
	generationAttemptId: string,
	outcome: PendingUsageFinalization["outcome"],
	inputTokens: number,
	outputTokens: number,
): Promise<void> {
	await db
		.update(generationAttempt)
		.set({ usageInputTokens: inputTokens, usageOutputTokens: outputTokens, updatedAt: DATABASE_NOW })
		.where(
			and(
				eq(generationAttempt.id, generationAttemptId),
				eq(generationAttempt.finalOutcome, outcome),
				eq(generationAttempt.providerInvoked, true),
				isNull(generationAttempt.usageInputTokens),
				isNull(generationAttempt.usageOutputTokens),
				isNull(generationAttempt.usageRecordedAt),
			),
		)
}

export async function markUsageRecorded(input: {
	generationAttemptId: string
	inputTokens: number
	outcome: PendingUsageFinalization["outcome"]
	outputTokens: number
}): Promise<void> {
	await db
		.update(generationAttempt)
		.set({ usageRecordedAt: DATABASE_NOW, updatedAt: DATABASE_NOW })
		.where(
			and(
				eq(generationAttempt.id, input.generationAttemptId),
				eq(generationAttempt.finalOutcome, input.outcome),
				eq(generationAttempt.usageInputTokens, input.inputTokens),
				eq(generationAttempt.usageOutputTokens, input.outputTokens),
				isNull(generationAttempt.usageRecordedAt),
			),
		)
}

export async function requestCancellation(
	conversationId: string,
	generationAttemptId?: string,
): Promise<Array<string>> {
	const conditions = [eq(generationAttempt.conversationId, conversationId), activeUnexpired()]
	if (generationAttemptId) conditions.push(eq(generationAttempt.id, generationAttemptId))
	const rows = await db
		.update(generationAttempt)
		.set({ cancellationRequestedAt: DATABASE_NOW, updatedAt: DATABASE_NOW })
		.where(and(...conditions))
		.returning({ id: generationAttempt.id })
	return rows.map((row) => row.id)
}

export async function getActiveGenerationAttempt(conversationId: string): Promise<{ id: string } | undefined> {
	const [row] = await db
		.select({ id: generationAttempt.id })
		.from(generationAttempt)
		.where(and(eq(generationAttempt.conversationId, conversationId), activeUnexpired()))
		.limit(1)
	return row
}

export async function recoverExpiredGenerationAttempts(): Promise<void> {
	return db.transaction(async (tx) => {
		await interruptExpiredGenerationAttempts(tx)
	})
}

export async function pruneDailyCounters(): Promise<void> {
	await db.delete(conversationDailyCounter).where(
		and(
			lt(conversationDailyCounter.day, DATABASE_DAY),
			sql`(${conversationDailyCounter.agentId}, ${conversationDailyCounter.networkHash}, ${conversationDailyCounter.day}) IN (${db
				.select({
					agentId: conversationDailyCounter.agentId,
					networkHash: conversationDailyCounter.networkHash,
					day: conversationDailyCounter.day,
				})
				.from(conversationDailyCounter)
				.where(lt(conversationDailyCounter.day, DATABASE_DAY))
				.limit(DAILY_COUNTER_PRUNE_BATCH_SIZE)})`,
		),
	)
}

type AgentDailyCount = {
	agentId: string
	count: number
	date: string
}

const conversationDay = sql<string>`to_char(${conversation.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
const messageDay = sql<string>`to_char(${message.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`

// Sparse per-agent daily series: days without activity have no row, the consumer zero-fills.
export async function getDailyConversationCountsByAgent(
	since: Date,
	scope: ReadonlyArray<string> | "all",
): Promise<Array<AgentDailyCount>> {
	return db
		.select({ agentId: conversation.agentId, date: conversationDay, count: count() })
		.from(conversation)
		.where(
			and(gte(conversation.createdAt, since), scope === "all" ? undefined : inArray(conversation.agentId, [...scope])),
		)
		.groupBy(conversation.agentId, conversationDay)
		.orderBy(conversation.agentId, conversationDay)
}

export async function getDailyMessageCountsByAgent(
	since: Date,
	scope: ReadonlyArray<string> | "all",
): Promise<Array<AgentDailyCount>> {
	return db
		.select({ agentId: conversation.agentId, date: messageDay, count: count() })
		.from(message)
		.innerJoin(conversation, eq(message.conversationId, conversation.id))
		.where(and(gte(message.createdAt, since), scope === "all" ? undefined : inArray(conversation.agentId, [...scope])))
		.groupBy(conversation.agentId, messageDay)
		.orderBy(conversation.agentId, messageDay)
}

type AgentConversationCount = {
	agentId: string
	count: number
}

// Conversations touched by any message since the cutoff, counted per owning agent.
export async function getActiveConversationCountsByAgent(
	cutoff: Date,
	scope: ReadonlyArray<string> | "all",
): Promise<Array<AgentConversationCount>> {
	return db
		.select({ agentId: conversation.agentId, count: countDistinct(message.conversationId) })
		.from(message)
		.innerJoin(conversation, eq(message.conversationId, conversation.id))
		.where(and(gte(message.createdAt, cutoff), scope === "all" ? undefined : inArray(conversation.agentId, [...scope])))
		.groupBy(conversation.agentId)
		.orderBy(conversation.agentId)
}

type ConversationSummaryRow = {
	agentId: string
	createdAt: Date
	messageCount: number
	preview: string | null
	referenceId: string
}

export async function listConversations(input: {
	agentIds: Array<string> | undefined
	limit: number
	offset: number
	previewLength: number
}): Promise<{ rows: Array<ConversationSummaryRow>; total: number }> {
	const where = input.agentIds ? inArray(conversation.agentId, input.agentIds) : undefined
	const [rows, [counted]] = await Promise.all([
		db
			.select({
				referenceId: conversation.referenceId,
				agentId: conversation.agentId,
				createdAt: conversation.createdAt,
				messageCount: sql<number>`(SELECT count(*)::int FROM message m WHERE m.conversation_id = conversation.id)`,
				preview: sql<
					string | null
				>`(SELECT left(regexp_replace((SELECT coalesce(string_agg(p->>'text', '' ORDER BY n), '') FROM jsonb_array_elements(m.parts) WITH ORDINALITY AS content(p, n) WHERE p->>'type' = 'text'), '^Site context:\n.*?\n\n---\n', ''), ${input.previewLength}) FROM message m WHERE m.conversation_id = conversation.id AND m.role = 'user' ORDER BY m.created_at, m.id LIMIT 1)`,
			})
			.from(conversation)
			.where(where)
			.orderBy(desc(conversation.createdAt), desc(conversation.referenceId))
			.limit(input.limit)
			.offset(input.offset),
		db.select({ total: count() }).from(conversation).where(where),
	])
	return { rows, total: counted?.total ?? 0 }
}

export async function findConversationByReference(
	referenceId: string,
): Promise<{ agentId: string; createdAt: Date; id: string; referenceId: string } | undefined> {
	const [row] = await db
		.select({
			id: conversation.id,
			agentId: conversation.agentId,
			referenceId: conversation.referenceId,
			createdAt: conversation.createdAt,
		})
		.from(conversation)
		.where(eq(conversation.referenceId, referenceId))
		.limit(1)
	return row
}
