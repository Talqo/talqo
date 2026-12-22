import type { AnalysisSourceBatch } from "@/modules/conversation/conversation.service.ts"
import type { TransactionSql } from "postgres"

import { db, sql as client } from "@/db/client.ts"
import { and, asc, count, desc, eq, getTableColumns, gt, inArray, notExists, sql } from "drizzle-orm"

import type { Extraction } from "./analysis.extraction.ts"
import type { ItemKind, PublishedItem, ReportStage, SourceItem } from "./analysis.types.ts"

import { snapshotFingerprint } from "./analysis.extraction.ts"
import * as schema from "./analysis.schema.ts"
import { ACTIVE_REPORT_STATUSES, StaleAnalysisWorkerError } from "./analysis.types.ts"

export type StoredReport = typeof schema.analysisReport.$inferSelect
export type StoredReportView = StoredReport & { empty: boolean }
type StoredSource = typeof schema.analysisSource.$inferSelect
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Job = { id: string; leaseToken: string }
const WORKER_LOCK = 172_336_941
const NEIGHBORS = 10
const CANDIDATES = 50
const SEARCH_CANDIDATES = 100
const INSERT_BATCH = 200
const MIN_QUESTION_CHATS = 2
const MAX_REPORT_ATTEMPTS = 3
function reportViewFields() {
	const source = db
		.select({ id: sql`1` })
		.from(schema.analysisSource)
		.where(eq(schema.analysisSource.reportId, schema.analysisReport.id))
	return {
		...getTableColumns(schema.analysisReport),
		empty: sql<boolean>`${schema.analysisReport.snapshotReady} AND ${notExists(source)}`,
	}
}

function owned(job: Job) {
	return and(
		eq(schema.analysisReport.id, job.id),
		eq(schema.analysisReport.leaseToken, job.leaseToken),
		eq(schema.analysisReport.status, "running"),
	)
}
async function guard(tx: Transaction, job: Job) {
	const [report] = await tx.select().from(schema.analysisReport).where(owned(job)).for("update")
	if (!report) throw new StaleAnalysisWorkerError()
	return report
}
export async function findReport(id: string) {
	const [report] = await db
		.select(reportViewFields())
		.from(schema.analysisReport)
		.where(eq(schema.analysisReport.id, id))
	return report
}
export async function findSubmission(agentId: string, requestId: string) {
	const [submission] = await db
		.select()
		.from(schema.analysisSubmission)
		.where(and(eq(schema.analysisSubmission.agentId, agentId), eq(schema.analysisSubmission.requestId, requestId)))
	return submission
}
export async function listReports(agentId: string, page: number, pageSize: number) {
	const reports = await db
		.select(reportViewFields())
		.from(schema.analysisReport)
		.where(eq(schema.analysisReport.agentId, agentId))
		.orderBy(desc(schema.analysisReport.createdAt), desc(schema.analysisReport.id))
		.limit(pageSize)
		.offset((page - 1) * pageSize)
	const [total] = await db
		.select({ count: count() })
		.from(schema.analysisReport)
		.where(eq(schema.analysisReport.agentId, agentId))
	const [latest] = await db
		.select(reportViewFields())
		.from(schema.analysisReport)
		.where(and(eq(schema.analysisReport.agentId, agentId), gt(schema.analysisReport.revision, 0)))
		.orderBy(desc(schema.analysisReport.createdAt), desc(schema.analysisReport.id))
		.limit(1)
	const [active] = await db
		.select(reportViewFields())
		.from(schema.analysisReport)
		.where(
			and(eq(schema.analysisReport.agentId, agentId), inArray(schema.analysisReport.status, ACTIVE_REPORT_STATUSES)),
		)
		.orderBy(asc(schema.analysisReport.createdAt), asc(schema.analysisReport.id))
		.limit(1)
	return { reports, total: total?.count ?? 0, latest, active }
}
export async function createReport(input: typeof schema.analysisReport.$inferInsert, requestId: string) {
	return db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.agentId}, 0))`)
		const [submission] = await tx
			.select()
			.from(schema.analysisSubmission)
			.where(
				and(eq(schema.analysisSubmission.agentId, input.agentId), eq(schema.analysisSubmission.requestId, requestId)),
			)
		if (submission) return submission.reportId
		const [active] = await tx
			.select({ id: schema.analysisReport.id })
			.from(schema.analysisReport)
			.where(
				and(
					eq(schema.analysisReport.agentId, input.agentId),
					eq(schema.analysisReport.period, input.period),
					inArray(schema.analysisReport.status, ACTIVE_REPORT_STATUSES),
				),
			)
			.orderBy(asc(schema.analysisReport.createdAt))
			.limit(1)
		const reportId = active?.id ?? input.id
		if (!active) await tx.insert(schema.analysisReport).values(input)
		await tx.insert(schema.analysisSubmission).values({ agentId: input.agentId, requestId, reportId, action: "create" })
		return reportId
	})
}
export async function retryReport(report: StoredReport, requestId: string) {
	return db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${report.agentId}, 0))`)
		const [submission] = await tx
			.select()
			.from(schema.analysisSubmission)
			.where(
				and(eq(schema.analysisSubmission.agentId, report.agentId), eq(schema.analysisSubmission.requestId, requestId)),
			)
		if (submission) return submission.reportId === report.id && submission.action === "retry"
		const updated = await tx
			.update(schema.analysisReport)
			.set({
				status: "queued",
				stage: "extraction",
				error: null,
				finishedAt: null,
				leaseToken: null,
				attempts: 0,
			})
			.where(
				and(
					eq(schema.analysisReport.id, report.id),
					eq(schema.analysisReport.snapshotReady, true),
					eq(schema.analysisReport.retryable, true),
					inArray(schema.analysisReport.status, ["failed", "incomplete", "cancelled"]),
				),
			)
			.returning({ id: schema.analysisReport.id })
		if (!updated.length) return false
		await tx
			.update(schema.analysisSource)
			.set({ status: "pending", error: null })
			.where(
				and(
					eq(schema.analysisSource.reportId, report.id),
					eq(schema.analysisSource.retryable, true),
					eq(schema.analysisSource.status, "failed"),
				),
			)
		await tx
			.insert(schema.analysisSubmission)
			.values({ agentId: report.agentId, requestId, reportId: report.id, action: "retry" })
		return true
	})
}
export async function cancelReport(id: string) {
	await db.transaction(async (tx) => {
		const [cancelled] = await tx
			.update(schema.analysisReport)
			.set({
				status: "cancelled",
				leaseToken: null,
				finishedAt: new Date(),
				retryable: sql`${schema.analysisReport.snapshotReady}`,
			})
			.where(and(eq(schema.analysisReport.id, id), inArray(schema.analysisReport.status, ACTIVE_REPORT_STATUSES)))
			.returning()
		if (cancelled && !cancelled.snapshotReady)
			await tx.delete(schema.analysisSource).where(eq(schema.analysisSource.reportId, id))
	})
}
export async function withWorkerLock(work: () => Promise<void>) {
	const reserved = await client.reserve()
	try {
		const [lock] = await reserved<Array<{ locked: boolean }>>`SELECT pg_try_advisory_lock(${WORKER_LOCK}) AS locked`
		if (lock?.locked) {
			try {
				await work()
			} finally {
				await reserved`SELECT pg_advisory_unlock(${WORKER_LOCK})`
			}
		}
	} finally {
		reserved.release()
	}
}
export async function claimReport(): Promise<StoredReport | undefined> {
	return db.transaction(async (tx) => {
		const [next] = await tx
			.select()
			.from(schema.analysisReport)
			.where(inArray(schema.analysisReport.status, ACTIVE_REPORT_STATUSES))
			.orderBy(asc(schema.analysisReport.createdAt), asc(schema.analysisReport.id))
			.limit(1)
			.for("update")
		if (!next) return undefined
		if (next.status === "running" && !next.snapshotReady) {
			await tx
				.update(schema.analysisReport)
				.set({ status: "failed", error: "snapshot_failed", retryable: false, leaseToken: null, finishedAt: new Date() })
				.where(eq(schema.analysisReport.id, next.id))
			await tx.delete(schema.analysisSource).where(eq(schema.analysisSource.reportId, next.id))
			return undefined
		}
		if (next.attempts >= MAX_REPORT_ATTEMPTS) {
			await tx
				.update(schema.analysisReport)
				.set({
					status: "failed",
					error: "processing_failed",
					retryable: next.snapshotReady,
					leaseToken: null,
					finishedAt: new Date(),
				})
				.where(eq(schema.analysisReport.id, next.id))
			if (!next.snapshotReady) await tx.delete(schema.analysisSource).where(eq(schema.analysisSource.reportId, next.id))
			return undefined
		}
		const [claimed] = await tx
			.update(schema.analysisReport)
			.set({ status: "running", leaseToken: crypto.randomUUID(), error: null, attempts: next.attempts + 1 })
			.where(eq(schema.analysisReport.id, next.id))
			.returning()
		return claimed
	})
}
export async function isOwned(job: Job) {
	return (await db.select({ id: schema.analysisReport.id }).from(schema.analysisReport).where(owned(job))).length > 0
}
export async function setStage(job: Job, stage: ReportStage) {
	const result = await db
		.update(schema.analysisReport)
		.set({ stage })
		.where(owned(job))
		.returning({ id: schema.analysisReport.id })
	if (!result.length) throw new StaleAnalysisWorkerError()
}
export async function saveSnapshotBatch(job: Job, captured: AnalysisSourceBatch) {
	await db.transaction(async (tx) => {
		await guard(tx, job)
		const batch = captured.conversations.map((source) => ({ id: crypto.randomUUID(), source }))
		await tx.insert(schema.analysisSource).values(
			batch.map(({ id, source }) => ({
				id,
				reportId: job.id,
				conversationId: source.id,
				referenceId: source.referenceId,
				fingerprint: snapshotFingerprint(source.messages),
			})),
		)
		const messages = batch.flatMap(({ id, source }) =>
			source.messages.map((message, position) => ({
				id: crypto.randomUUID(),
				sourceId: id,
				messageId: message.id,
				position,
				role: message.role,
				outcome: message.outcome,
				text: message.text,
			})),
		)
		for (let offset = 0; offset < messages.length; offset += INSERT_BATCH)
			await tx.insert(schema.analysisSourceMessage).values(messages.slice(offset, offset + INSERT_BATCH))
	})
}
export async function finishSnapshot(job: Job, cutoff: Date) {
	const updated = await db
		.update(schema.analysisReport)
		.set({ snapshotReady: true, cutoff })
		.where(owned(job))
		.returning({ id: schema.analysisReport.id })
	if (!updated.length) throw new StaleAnalysisWorkerError()
}
export async function sources(reportId: string) {
	return db
		.select()
		.from(schema.analysisSource)
		.where(eq(schema.analysisSource.reportId, reportId))
		.orderBy(asc(schema.analysisSource.id))
}
export async function sourceMessages(sourceId: string) {
	return db
		.select()
		.from(schema.analysisSourceMessage)
		.where(eq(schema.analysisSourceMessage.sourceId, sourceId))
		.orderBy(asc(schema.analysisSourceMessage.position))
}
async function insertExtractedItem(
	tx: Transaction,
	extractionId: string,
	kind: ItemKind,
	item: Extraction["needs"][number] | Extraction["observations"][number],
	messageIds: Map<string, string>,
) {
	const id = crypto.randomUUID()
	await tx.insert(schema.analysisExtractedItem).values({
		id,
		extractionId,
		localId: item.id,
		kind,
		text: item.text,
		category: "category" in item ? item.category : null,
		advice: "advice" in item ? item.advice : "",
	})
	const evidenceRows = item.evidence.map((evidence) => {
		const sourceMessageId = messageIds.get(evidence.messageId)
		if (!sourceMessageId) throw new Error("Missing validated evidence")
		return { id: crypto.randomUUID(), itemId: id, sourceMessageId, quote: evidence.quote }
	})
	for (let offset = 0; offset < evidenceRows.length; offset += INSERT_BATCH)
		await tx.insert(schema.analysisExtractedEvidence).values(evidenceRows.slice(offset, offset + INSERT_BATCH))
	return id
}
async function insertExtractionItems(tx: Transaction, sourceId: string, extractionId: string, result: Extraction) {
	const messages = await tx
		.select()
		.from(schema.analysisSourceMessage)
		.where(eq(schema.analysisSourceMessage.sourceId, sourceId))
	const messageIds = new Map(messages.map((message) => [message.messageId, message.id]))
	const needIds = new Map<string, string>()
	for (const item of result.needs)
		needIds.set(item.id, await insertExtractedItem(tx, extractionId, "question", item, messageIds))
	for (const item of result.observations) {
		const observationId = await insertExtractedItem(tx, extractionId, "finding", item, messageIds)
		for (const localId of item.needIds) {
			const needId = needIds.get(localId)
			if (!needId) throw new Error("Missing validated need")
			await tx.insert(schema.analysisObservationNeed).values({ observationId, needId })
		}
	}
}
export async function attachExtraction(job: Job, source: StoredSource, key: string, result?: Extraction) {
	return db.transaction(async (tx) => {
		const report = await guard(tx, job)
		const [existing] = await tx
			.select()
			.from(schema.analysisExtraction)
			.where(
				and(
					eq(schema.analysisExtraction.agentId, report.agentId),
					eq(schema.analysisExtraction.conversationId, source.conversationId),
					eq(schema.analysisExtraction.key, key),
				),
			)
		let extractionId = existing?.id
		if (!extractionId) {
			if (!result) return false
			extractionId = crypto.randomUUID()
			await tx.insert(schema.analysisExtraction).values({
				id: extractionId,
				sourceId: source.id,
				agentId: report.agentId,
				conversationId: source.conversationId,
				key,
			})
			await insertExtractionItems(tx, source.id, extractionId, result)
		}
		await tx.insert(schema.analysisSourceExtraction).values({ sourceId: source.id, extractionId }).onConflictDoNothing()
		await tx
			.update(schema.analysisSource)
			.set({ status: "done", error: null, retryable: false })
			.where(eq(schema.analysisSource.id, source.id))
		return true
	})
}
export async function failSource(job: Job, sourceId: string, error: string, retryable: boolean) {
	await db.transaction(async (tx) => {
		await guard(tx, job)
		await tx
			.update(schema.analysisSource)
			.set({ status: "failed", error, retryable })
			.where(and(eq(schema.analysisSource.id, sourceId), eq(schema.analysisSource.reportId, job.id)))
	})
}
export async function extractedItems(reportId: string, kind: ItemKind): Promise<Array<SourceItem>> {
	return client<Array<SourceItem>>`
		SELECT item.id, source.conversation_id AS "conversationId", item.text, item.advice, item.category,
			jsonb_agg(jsonb_build_object('messageId', msg.message_id, 'quote', evidence.quote) ORDER BY msg.position,evidence.id) AS evidence
		FROM analysis_source selected
		JOIN analysis_source_extraction reuse ON reuse.source_id=selected.id
		JOIN analysis_extraction extraction ON extraction.id=reuse.extraction_id
		JOIN analysis_source source ON source.id=extraction.source_id
		JOIN analysis_extracted_item item ON item.extraction_id=extraction.id
		JOIN analysis_extracted_evidence evidence ON evidence.item_id=item.id
		JOIN analysis_source_message msg ON msg.id=evidence.source_message_id
		WHERE selected.report_id=${reportId} AND selected.status='done' AND item.kind=${kind}
		GROUP BY item.id, source.conversation_id ORDER BY item.id`
}
export async function cachedEmbedding(agentId: string, key: string) {
	const [row] = await db
		.select({ id: schema.analysisEmbedding.id })
		.from(schema.analysisEmbedding)
		.where(and(eq(schema.analysisEmbedding.agentId, agentId), eq(schema.analysisEmbedding.key, key)))
	return row
}
export async function saveEmbedding(job: Job, input: { itemId: string; key: string; vector?: Array<number> }) {
	await db.transaction(async (tx) => {
		const report = await guard(tx, job)
		if (input.vector)
			await tx
				.insert(schema.analysisEmbedding)
				.values({
					id: crypto.randomUUID(),
					agentId: report.agentId,
					key: input.key,
					dimensions: input.vector.length,
					vector: JSON.stringify(input.vector),
				})
				.onConflictDoNothing()
		const [embedding] = await tx
			.select({ id: schema.analysisEmbedding.id })
			.from(schema.analysisEmbedding)
			.where(and(eq(schema.analysisEmbedding.agentId, report.agentId), eq(schema.analysisEmbedding.key, input.key)))
		if (!embedding) throw new Error("Missing embedding result")
		await tx
			.insert(schema.analysisItemEmbedding)
			.values({ reportId: job.id, itemId: input.itemId, embeddingId: embedding.id })
			.onConflictDoNothing()
	})
}
function neighborDimensions(size: { min: number | null; max: number | null } | undefined) {
	if (size?.min == null) return undefined
	if (size.min !== size.max) throw new Error("Incompatible embedding dimensions")
	return size.min
}
async function prepareNeighborTable(tx: TransactionSql, reportId: string, dimensions: number) {
	await tx.unsafe(
		`CREATE TEMP TABLE analysis_neighbors(id text PRIMARY KEY,embedding vector NOT NULL,quantized bit(${dimensions}) NOT NULL) ON COMMIT DROP`,
	)
	await tx`INSERT INTO analysis_neighbors SELECT DISTINCT ON(e.id) e.id,e.vector,binary_quantize(e.vector) FROM analysis_item_embedding link JOIN analysis_embedding e ON e.id=link.embedding_id WHERE link.report_id=${reportId} ORDER BY e.id`
	await tx`CREATE INDEX ON analysis_neighbors USING hnsw(quantized bit_hamming_ops)`
	await tx.unsafe(`SET LOCAL hnsw.ef_search=${SEARCH_CANDIDATES}`)
	await tx`ANALYZE analysis_neighbors`
}
type NeighborEdge = { source: string; target: string | null; distance: number | null }
async function batchNeighborEdges(tx: TransactionSql, after: string, dimensions: number): Promise<Array<NeighborEdge>> {
	return tx.unsafe<Array<NeighborEdge>>(
		`WITH batch AS (
			SELECT id,embedding FROM analysis_neighbors WHERE id>$1 ORDER BY id LIMIT ${INSERT_BATCH}
		)
		SELECT source.id AS source,nearest.id AS target,nearest.distance
		FROM batch source
		LEFT JOIN LATERAL (
			SELECT candidate.id,candidate.distance
			FROM (
				SELECT id,embedding,source.embedding <=> embedding AS distance
				FROM analysis_neighbors
				WHERE id<>source.id
				ORDER BY quantized <~> binary_quantize(source.embedding)::bit(${dimensions})
				LIMIT ${CANDIDATES}
			) candidate
			ORDER BY candidate.distance,candidate.id
			LIMIT ${NEIGHBORS}
		) nearest ON true
		ORDER BY source.id,nearest.distance,nearest.id`,
		[after],
	)
}
async function walkNeighborEdges(
	tx: TransactionSql,
	job: Job,
	dimensions: number,
	onEdge: (source: string, target: string, weight: number) => void,
) {
	let after = ""
	while (true) {
		const edges = await batchNeighborEdges(tx, after, dimensions)
		const last = edges.at(-1)
		if (!last) break
		after = last.source
		if (!(await isOwned(job))) throw new StaleAnalysisWorkerError()
		for (const edge of edges)
			if (edge.target !== null && edge.distance !== null) onEdge(edge.source, edge.target, 1 - edge.distance)
	}
}
export async function neighborEdges(job: Job, onEdge: (source: string, target: string, weight: number) => void) {
	await client.begin(async (tx) => {
		const [size] = await tx<Array<{ min: number | null; max: number | null }>>`
			SELECT min(e.dimensions) AS min,max(e.dimensions) AS max FROM analysis_item_embedding link JOIN analysis_embedding e ON e.id=link.embedding_id WHERE link.report_id=${job.id}`
		const dimensions = neighborDimensions(size)
		if (dimensions === undefined) return
		await prepareNeighborTable(tx, job.id, dimensions)
		await walkNeighborEdges(tx, job, dimensions, onEdge)
	})
}
export async function needEmbeddings(reportId: string) {
	return db
		.select({ itemId: schema.analysisItemEmbedding.itemId, embeddingId: schema.analysisItemEmbedding.embeddingId })
		.from(schema.analysisItemEmbedding)
		.where(eq(schema.analysisItemEmbedding.reportId, reportId))
}
export async function observationNeeds(reportId: string) {
	return client<Array<{ observationId: string; needId: string }>>`
		SELECT relation.observation_id AS "observationId",relation.need_id AS "needId"
		FROM analysis_source source JOIN analysis_source_extraction reuse ON reuse.source_id=source.id
		JOIN analysis_extracted_item item ON item.extraction_id=reuse.extraction_id
		JOIN analysis_observation_need relation ON relation.observation_id=item.id
		WHERE source.report_id=${reportId} AND source.status='done'`
}
export async function publish(job: Job, items: Array<PublishedItem>, incomplete: boolean, retryable: boolean) {
	await db.transaction(async (tx) => {
		const report = await guard(tx, job)
		const revision = report.revision + 1
		for (const item of items) {
			const id = crypto.randomUUID()
			await tx.insert(schema.analysisReportItem).values({
				id,
				reportId: job.id,
				revision,
				kind: item.kind,
				category: item.category,
				title: item.title,
				explanation: item.explanation,
				advice: item.advice,
			})
			const members = item.sourceIds.map((extractedItemId) => ({ itemId: id, extractedItemId }))
			for (let offset = 0; offset < members.length; offset += INSERT_BATCH)
				await tx.insert(schema.analysisReportItemSource).values(members.slice(offset, offset + INSERT_BATCH))
		}
		await tx
			.update(schema.analysisReport)
			.set({
				revision,
				status: incomplete ? "incomplete" : "ready",
				stage: "finished",
				error: incomplete ? "some_conversations_failed" : null,
				retryable,
				leaseToken: null,
				finishedAt: new Date(),
			})
			.where(owned(job))
	})
}
export async function failReport(job: Job, error: string, retryable: boolean) {
	await db.transaction(async (tx) => {
		const [failed] = await tx
			.update(schema.analysisReport)
			.set({ status: "failed", error, retryable, leaseToken: null, finishedAt: new Date() })
			.where(owned(job))
			.returning()
		if (failed && !failed.snapshotReady)
			await tx.delete(schema.analysisSource).where(eq(schema.analysisSource.reportId, job.id))
	})
}
export async function listItems(report: StoredReport, kind: ItemKind, page: number, pageSize: number) {
	const [result] = await client<
		Array<{
			total: number
			items: Array<{
				id: string
				category: SourceItem["category"]
				title: string
				explanation: string
				advice: string
				chatCount: number
			}>
		}>
	>`
		WITH items AS (
			SELECT item.id,item.category,item.title,item.explanation,item.advice,count(DISTINCT source.conversation_id)::int AS "chatCount"
			FROM analysis_report_item item JOIN analysis_report_item_source membership ON membership.item_id=item.id
			JOIN analysis_extracted_item extracted ON extracted.id=membership.extracted_item_id
			JOIN analysis_extraction extraction ON extraction.id=extracted.extraction_id
			JOIN analysis_source source ON source.id=extraction.source_id
			WHERE item.report_id=${report.id} AND item.revision=${report.revision} AND item.kind=${kind}
				AND EXISTS(SELECT 1 FROM analysis_extracted_evidence evidence WHERE evidence.item_id=extracted.id)
			GROUP BY item.id
			${kind === "question" ? client`HAVING count(DISTINCT source.conversation_id) >= ${MIN_QUESTION_CHATS}` : client``})
		SELECT (SELECT count(*)::int FROM items) AS total,
			coalesce((SELECT jsonb_agg(page) FROM (SELECT * FROM items ORDER BY "chatCount" DESC,title,id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}) page),'[]'::jsonb) AS items`
	if (!result) throw new Error("Missing analysis item page")
	return result
}
export async function itemEvidence(report: StoredReport, itemId: string) {
	return client<Array<{ conversationId: string; messages: Array<{ messageId: string; role: string; quote: string }> }>>`
		WITH examples AS (
			SELECT DISTINCT ON (source.reference_id) source.reference_id, extracted.id
			FROM analysis_report_item item JOIN analysis_report_item_source membership ON membership.item_id=item.id
			JOIN analysis_extracted_item extracted ON extracted.id=membership.extracted_item_id
			JOIN analysis_extraction extraction ON extraction.id=extracted.extraction_id
			JOIN analysis_source source ON source.id=extraction.source_id
			WHERE item.id=${itemId} AND item.report_id=${report.id} AND item.revision=${report.revision}
				AND EXISTS(SELECT 1 FROM analysis_extracted_evidence evidence WHERE evidence.item_id=extracted.id)
			ORDER BY source.reference_id, extracted.id LIMIT 3
		)
		SELECT examples.reference_id AS "conversationId",
			jsonb_agg(jsonb_build_object('messageId',message.message_id,'role',message.role,'quote',evidence.quote) ORDER BY message.position,evidence.id) AS messages
		FROM examples JOIN analysis_extracted_evidence evidence ON evidence.item_id=examples.id
		JOIN analysis_source_message message ON message.id=evidence.source_message_id
		GROUP BY examples.reference_id ORDER BY examples.reference_id`
}
