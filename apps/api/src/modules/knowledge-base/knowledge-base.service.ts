import type { ReservedSql } from "postgres"

import { env } from "@/config/env.ts"
import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { isForeignKeyViolation, isUniqueViolation } from "@/lib/pg-error.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as roles from "@/modules/roles/roles.service.ts"
import { constants as fsConstants } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { extname, join } from "node:path"
import { z } from "zod"

import { chunkFile } from "./docling-client.ts"
import * as repository from "./knowledge-base.repository.ts"
import { IngestionError, processPendingSources } from "./knowledge-base.worker.ts"
import {
	canonicalWebsiteUrl,
	crawlWebsite,
	MAX_WEBSITE_PAGES,
	MAX_WEBSITE_URL_LENGTH,
	WEBSITE_CRAWL_TIMEOUT_MS,
	WebsiteCrawlError,
} from "./website-crawler.ts"

/* eslint-disable no-magic-numbers */
export const MAX_FILE_SIZE_MB = 10
export const BYTES_PER_MB = 1024 * 1024
export const MAX_FILE_NAME_LENGTH = 255
const MULTIPART_MARGIN_BYTES = 1024 * 1024
/* eslint-enable no-magic-numbers */

export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * BYTES_PER_MB
export const MAX_UPLOAD_BODY_BYTES = MAX_FILE_SIZE_BYTES + MULTIPART_MARGIN_BYTES
export { MAX_WEBSITE_PAGES, MAX_WEBSITE_URL_LENGTH }

export const ALLOWED_EXTENSIONS = [".docx", ".md", ".pdf", ".txt"] as const
export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number]
const ALLOWED_EXTENSION_SET: ReadonlySet<string> = new Set(ALLOWED_EXTENSIONS)

function isAllowedExtension(extension: string): extension is AllowedExtension {
	return ALLOWED_EXTENSION_SET.has(extension)
}

// A rejected extension is free-form operator input, so it is reported only as "other".
export function uploadExtension(name: string): AllowedExtension | "other" {
	const extension = extname(name).toLowerCase()
	return isAllowedExtension(extension) ? extension : "other"
}

const UPLOAD_DIR = env.TALQO_UPLOAD_DIR ?? join(tmpdir(), "talqo")

const FORBIDDEN_NAME_CHARS = /[/\\\0]|\.{2}/

const fileNameSchema = z
	.string()
	.min(1, "File name must not be empty")
	.max(MAX_FILE_NAME_LENGTH, `File name exceeds the ${MAX_FILE_NAME_LENGTH} character limit`)
	.refine((name) => !FORBIDDEN_NAME_CHARS.test(name), "File name contains forbidden characters")
	.refine(
		(name) => Buffer.byteLength(name, "utf8") <= MAX_FILE_NAME_LENGTH,
		`File name exceeds the ${MAX_FILE_NAME_LENGTH} byte limit`,
	)

type StoredFile = {
	name: string
	sizeBytes: number
	createdAt: Date
}
export type IndexedFile = StoredFile & {
	embeddingStatus: repository.FileStatus
	embeddingError: repository.FileFailureReason | null
}

export type IndexedWebsite = {
	id: string
	url: string
	createdAt: Date
	embeddingStatus: repository.FileStatus
	embeddingError: repository.FailureReason | null
}

class FileExistsError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_FILE_NAME_TAKEN, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
class FileNotFoundError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_FILE_NOT_FOUND, HTTP_STATUS.NOT_FOUND, message, undefined, options)
	}
}
export class InvalidFileError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_FILE_INVALID, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
class FileTooLargeError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.PAYLOAD_TOO_LARGE, HTTP_STATUS.PAYLOAD_TOO_LARGE, message, undefined, options)
	}
}

export class InvalidWebsiteError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_WEBSITE_INVALID, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
class DuplicateWebsiteError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_WEBSITE_DUPLICATE, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
class WebsiteNotFoundError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_WEBSITE_NOT_FOUND, HTTP_STATUS.NOT_FOUND, message, undefined, options)
	}
}
class WebsiteNotRefreshableError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_WEBSITE_NOT_REFRESHABLE, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}

function agentDir(agentId: string): string {
	return join(UPLOAD_DIR, agentId)
}

function buildFile(name: string, stats: { size: number; birthtime: Date; mtime: Date }): StoredFile {
	// birthtime is unreliable on some filesystems; fall back to mtime.
	const createdAt = stats.birthtime.getTime() === 0 ? stats.mtime : stats.birthtime
	return { name, sizeBytes: stats.size, createdAt }
}

export function validateName(name: string): void {
	const result = fileNameSchema.safeParse(name)
	if (!result.success) throw new InvalidFileError(z.prettifyError(result.error))
}

export function validateUpload(file: { name: string; size: number }): void {
	const ext = extname(file.name).toLowerCase()
	if (!isAllowedExtension(ext)) {
		const allowed = ALLOWED_EXTENSIONS.map((extension) => extension.slice(1).toUpperCase()).join(", ")
		throw new InvalidFileError(`File type ${ext || "(none)"} is not allowed; use ${allowed}`)
	}
	validateName(file.name)
	if (file.size > MAX_FILE_SIZE_BYTES) {
		throw new FileTooLargeError(`File exceeds the ${MAX_FILE_SIZE_MB} MB size limit`)
	}
}

export function resolveRenameTarget(name: string, requested: string): string {
	const trimmed = requested.trim()
	if (!trimmed) throw new InvalidFileError("File name must not be empty")
	const ext = extname(name).toLowerCase()
	const target = trimmed.toLowerCase().endsWith(ext) ? trimmed : `${trimmed}${ext}`
	validateName(target)
	return target
}

async function list(agentId: string): Promise<Array<StoredFile>> {
	const dir = agentDir(agentId)
	let entries: Array<string>
	try {
		entries = await readdir(dir)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
		throw error
	}
	const files = await Promise.all(entries.map(async (name) => buildFile(name, await stat(join(dir, name)))))
	return files.toSorted((a, b) => a.name.localeCompare(b.name))
}

function isFileMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT"
}

async function listAgentDirectories(): Promise<Array<string>> {
	try {
		const entries = await readdir(UPLOAD_DIR, { withFileTypes: true })
		return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
	} catch (error) {
		if (!isFileMissing(error)) throw error
		return []
	}
}

async function put(agentId: string, name: string, data: ArrayBuffer): Promise<StoredFile> {
	const dir = agentDir(agentId)
	await mkdir(dir, { recursive: true })
	const path = join(dir, name)
	try {
		// wx fails if the file already exists: names are unique per agent directory.
		await writeFile(path, new Uint8Array(data), { flag: "wx" })
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileExistsError(`File ${name} already exists`)
		throw error
	}
	return buildFile(name, await stat(path))
}

export async function get(agentId: string, name: string): Promise<Uint8Array> {
	try {
		return await readFile(join(agentDir(agentId), name))
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileNotFoundError(`File ${name} not found`)
		throw error
	}
}

async function requireFile(agentId: string, name: string): Promise<void> {
	try {
		await stat(join(agentDir(agentId), name))
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileNotFoundError(`File ${name} not found`)
		throw error
	}
}

// COPYFILE_EXCL must succeed before removing the source: otherwise renaming to an existing name would clobber it.
async function renameFile(agentId: string, oldName: string, newName: string): Promise<StoredFile> {
	const dir = agentDir(agentId)
	const source = join(dir, oldName)
	const target = join(dir, newName)
	let copied = false
	try {
		if (newName === oldName) {
			return buildFile(newName, await stat(source))
		}
		await copyFile(source, target, fsConstants.COPYFILE_EXCL)
		copied = true
		const file = buildFile(newName, await stat(target))
		await unlink(source)
		return file
	} catch (error) {
		if (copied) {
			await unlink(target).catch((compensationError: unknown) =>
				console.error("agent-file.rename.compensation_failed", { agentId, newName, compensationError }),
			)
			throw error
		}
		const code = (error as NodeJS.ErrnoException).code
		if (code === "EEXIST") throw new FileExistsError(`File ${newName} already exists`, { cause: error })
		if (code === "ENOENT") throw new FileNotFoundError(`File ${oldName} not found`, { cause: error })
		throw error
	}
}

async function remove(agentId: string, name: string): Promise<void> {
	try {
		await unlink(join(agentDir(agentId), name))
	} catch (error) {
		if (!isFileMissing(error)) throw error
		throw new FileNotFoundError(`File ${name} not found`)
	}
}

export async function removeAgentDir(agentId: string): Promise<void> {
	await rm(agentDir(agentId), { force: true, recursive: true })
}

const WORKER_INTERVAL_MS = 3000
// A hung embedding call would stall the strictly-serial ingestion worker, so it is bounded.
const EMBEDDING_TIMEOUT_MS = 60_000
// Derive the advisory-lock key from the feature name; mask to a signed bigint for Postgres.
const SIGNED_BIGINT_MASK = 0x7f_ff_ff_ff_ff_ff_ff_ffn
const WORKER_LOCK_KEY = Bun.hash("knowledge-base-ingestion") & SIGNED_BIGINT_MASK

class FileNotRetryableError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.AGENT_FILE_NOT_RETRYABLE, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}

export async function upload(agentId: string, name: string, data: ArrayBuffer): Promise<IndexedFile> {
	const stored = await put(agentId, name, data)
	try {
		await repository.enqueue(agentId, name)
	} catch (error) {
		await remove(agentId, name).catch((compensationError: unknown) =>
			console.error("agent-file.upload.compensation_failed", { agentId, name, compensationError }),
		)
		throw error
	}
	return { ...stored, embeddingStatus: "pending", embeddingError: null }
}

export async function listWithStatus(agentId: string): Promise<Array<IndexedFile>> {
	const listed = await list(agentId)
	const statuses = await repository.statuses(agentId)
	return listed.map((file) => {
		const status = statuses.get(file.name)
		return Object.assign(file, {
			embeddingStatus: status?.status ?? "pending",
			embeddingError: status?.error ?? null,
		})
	})
}

export async function rename(agentId: string, oldName: string, newName: string): Promise<IndexedFile> {
	let moved = false
	let file: StoredFile
	try {
		file = await repository.rename(agentId, oldName, newName, async () => {
			const renamed = await renameFile(agentId, oldName, newName)
			moved = true
			return renamed
		})
	} catch (error) {
		if (moved) {
			await renameFile(agentId, newName, oldName).catch((compensationError: unknown) =>
				console.error("agent-file.rename.compensation_failed", { agentId, newName, compensationError }),
			)
		}
		throw error
	}
	const status = (await repository.statuses(agentId)).get(newName)
	return { ...file, embeddingStatus: status?.status ?? "pending", embeddingError: status?.error ?? null }
}

export async function deleteFile(agentId: string, name: string): Promise<void> {
	// Unlink first: a failure other than ENOENT must surface, otherwise recoverUploads resurrects the file on restart. A DB failure leaves a ghost row that the startup sweep removes.
	try {
		await unlink(join(agentDir(agentId), name))
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
	}
	await repository.remove(agentId, name)
}

export async function retryEmbedding(agentId: string, name: string): Promise<void> {
	await requireFile(agentId, name)
	if (!(await repository.retry(agentId, name))) throw new FileNotRetryableError("File is not in a failed state")
}

export function normalizeWebsiteUrl(input: string): string {
	try {
		return canonicalWebsiteUrl(input)
	} catch (error) {
		if (error instanceof WebsiteCrawlError) {
			throw new InvalidWebsiteError(`Use a public HTTP(S) address no longer than ${MAX_WEBSITE_URL_LENGTH} characters`)
		}
		throw error
	}
}

function toIndexedWebsite(website: repository.StoredWebsite): IndexedWebsite {
	return {
		id: website.id,
		url: website.name,
		createdAt: website.createdAt,
		embeddingStatus: website.status,
		embeddingError: website.error,
	}
}

export async function addWebsite(actor: roles.Actor, agentId: string, input: string): Promise<IndexedWebsite> {
	await roles.requireAgentPermission(actor.id, agentId, roles.AgentPermission.AgentManage)
	const url = normalizeWebsiteUrl(input)
	try {
		return toIndexedWebsite(await repository.insertWebsite(agentId, url))
	} catch (error) {
		if (isUniqueViolation(error)) throw new DuplicateWebsiteError("This website was already added")
		throw error
	}
}

export async function listWebsites(actor: roles.Actor, agentId: string): Promise<Array<IndexedWebsite>> {
	await roles.requireAgentPermission(actor.id, agentId, roles.AgentPermission.AgentRead)
	return (await repository.listWebsites(agentId)).map(toIndexedWebsite)
}

export async function refreshWebsite(actor: roles.Actor, agentId: string, websiteId: string): Promise<void> {
	await roles.requireAgentPermission(actor.id, agentId, roles.AgentPermission.AgentManage)
	if (await repository.refreshWebsite(agentId, websiteId)) return
	if (!(await repository.findWebsite(agentId, websiteId))) throw new WebsiteNotFoundError("Website not found")
	throw new WebsiteNotRefreshableError("Only ready or failed websites can be refreshed")
}

const activeWebsiteConversions = new Map<string, AbortController>()

export async function deleteWebsite(actor: roles.Actor, agentId: string, websiteId: string): Promise<void> {
	await roles.requireAgentPermission(actor.id, agentId, roles.AgentPermission.AgentManage)
	if (!(await repository.removeWebsite(agentId, websiteId))) throw new WebsiteNotFoundError("Website not found")
	activeWebsiteConversions.get(websiteId)?.abort()
}

const RETRIEVAL_TOP_K = 5

export async function searchKnowledge(agentId: string, text: string, signal?: AbortSignal): Promise<Array<string>> {
	// Without indexed files there is nothing to match, so skip the paid embedding call.
	if (!(await repository.hasReadyFiles(agentId))) return []
	const operation = await aiProvider.prepareEmbeddingOperation()
	return repository.search(
		agentId,
		await operation.embed(text, { purpose: "knowledge-base", agentId, stage: "retrieval" }, signal),
		operation.key,
		RETRIEVAL_TOP_K,
	)
}

async function recoverAgentUploads(agentId: string): Promise<void> {
	try {
		await Promise.all((await list(agentId)).map((file) => repository.enqueue(agentId, file.name)))
	} catch (error) {
		if (!isForeignKeyViolation(error)) throw error
	}
}

async function recoverUploads(): Promise<void> {
	// Enqueue one agent at a time to avoid flooding the database.
	for (const agentId of await listAgentDirectories()) {
		await recoverAgentUploads(agentId)
	}
}

export async function reconcileDanglingRows(): Promise<void> {
	// A missing uploads root means unreadable storage: every stat would read ENOENT and the sweep would wipe the index.
	try {
		await stat(UPLOAD_DIR)
	} catch {
		console.error("agent-file.recovery.root_missing", { skipped: true })
		return
	}
	const rows = await repository.listAll()
	const missing: Array<{ agentId: string; name: string }> = []
	await Promise.all(
		rows.map(async (row) => {
			try {
				await stat(join(agentDir(row.agentId), row.name))
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
				missing.push(row)
			}
		}),
	)
	if (!missing.length) return
	await Promise.all(missing.map((row) => repository.remove(row.agentId, row.name)))
	console.error("agent-file.recovery.dangling_rows_removed", { scanned: rows.length, removed: missing.length })
}

export function websiteIngestionError(error: WebsiteCrawlError): IngestionError {
	return new IngestionError(error.reason, { cause: error })
}

export async function convertWebsite(
	job: repository.Job,
	timeoutMs = WEBSITE_CRAWL_TIMEOUT_MS,
): Promise<Array<string>> {
	const controller = new AbortController()
	let timeout = setTimeout(() => controller.abort(), timeoutMs)
	activeWebsiteConversions.set(job.id, controller)
	try {
		let pages: Awaited<ReturnType<typeof crawlWebsite>>
		try {
			pages = await crawlWebsite(job.name, {
				signal: controller.signal,
				allowLoopback: env.TALQO_ALLOW_LOOPBACK_CRAWLING,
			})
		} catch (error) {
			if (error instanceof WebsiteCrawlError) throw websiteIngestionError(error)
			throw error
		}
		clearTimeout(timeout)
		timeout = setTimeout(() => controller.abort(), timeoutMs)
		const texts: Array<string> = []
		for (const [pageIndex, page] of pages.entries()) {
			try {
				if (controller.signal.aborted) throw controller.signal.reason
				texts.push(
					...(await chunkFile(
						`website-page-${pageIndex + 1}.html`,
						page.html,
						env.TALQO_DOCLING_URL,
						undefined,
						controller.signal,
					)),
				)
			} catch (error) {
				throw new IngestionError("conversion-failed", { cause: error })
			}
		}
		return texts
	} finally {
		clearTimeout(timeout)
		if (activeWebsiteConversions.get(job.id) === controller) activeWebsiteConversions.delete(job.id)
	}
}

async function convert(job: repository.Job): Promise<Array<string>> {
	if (job.kind === "website") return convertWebsite(job)
	try {
		const file = await repository.readForIngestion(job, (name) => get(job.agentId, name))
		if (!file) return []
		return await chunkFile(file.name, file.data, env.TALQO_DOCLING_URL)
	} catch (error) {
		throw new IngestionError("conversion-failed", { cause: error })
	}
}

type WorkerConnection = ReservedSql
type EmbeddingOperation = Awaited<ReturnType<typeof aiProvider.prepareEmbeddingOperation>>
type IngestionDependencies = Parameters<typeof processPendingSources<repository.Job>>[0]

async function acquireWorkerLock(connection: WorkerConnection): Promise<boolean> {
	const result = await connection<
		Array<{ acquired: boolean }>
	>`SELECT pg_try_advisory_lock(${WORKER_LOCK_KEY.toString()}::bigint) AS acquired`
	return result[0]?.acquired ?? false
}

async function unlockWorker(connection: WorkerConnection): Promise<void> {
	await connection`SELECT pg_advisory_unlock(${WORKER_LOCK_KEY.toString()}::bigint)`
}

export async function failSource(job: repository.Job, error: unknown): Promise<void> {
	const reason = error instanceof IngestionError ? error.reason : "unknown"
	const payload = { agentId: job.agentId, jobId: job.id, kind: job.kind, reason }
	console.error("agent-file.embedding.failed", job.kind === "file" ? { ...payload, file: job.name } : payload)
	await repository.fail(job, reason)
}

async function currentEmbeddingKey(): Promise<string | undefined> {
	try {
		return (await aiProvider.prepareEmbeddingOperation()).key
	} catch (error) {
		if (error instanceof aiProvider.UnusableConfigurationError) return undefined
		throw error
	}
}

function ingestionDependencies(model: EmbeddingOperation, connection: WorkerConnection): IngestionDependencies {
	return {
		claim: async () => {
			await connection`SELECT 1`
			return repository.claim(model.key)
		},
		convert,
		embed: async (text, job) => {
			await connection`SELECT 1`
			try {
				return await model.embed(text, { purpose: "knowledge-base", agentId: job.agentId, stage: "ingestion" })
			} catch (error) {
				throw new IngestionError("provider-error", {
					cause: error,
				})
			}
		},
		complete: async (job, chunks) => {
			await connection`SELECT 1`
			const currentKey = await currentEmbeddingKey()
			if (currentKey !== model.key) {
				await repository.requeue(job)
				return false
			}
			await repository.complete(job, model.key, chunks)
			return true
		},
		fail: failSource,
	}
}

function logWorkerFailure(error: unknown): void {
	if (!(error instanceof aiProvider.UnusableConfigurationError)) console.error("agent-file.worker.failed", { error })
}

async function runIngestionBatch(connection: WorkerConnection): Promise<void> {
	const model = await aiProvider.prepareEmbeddingOperation({ timeoutMs: EMBEDDING_TIMEOUT_MS, background: true })
	await repository.reindexChanged(model.key)
	await processPendingSources(ingestionDependencies(model, connection))
}

async function processIngestionBatch(connection: WorkerConnection): Promise<void> {
	try {
		await runIngestionBatch(connection)
	} catch (error) {
		logWorkerFailure(error)
	}
}

async function runIngestionLoop(connection: WorkerConnection): Promise<void> {
	// Each batch finishes before the next poll.
	while (true) {
		await connection`SELECT 1`
		await processIngestionBatch(connection)
		await Bun.sleep(WORKER_INTERVAL_MS)
	}
}

async function recoverAndRunWorker(connection: WorkerConnection): Promise<void> {
	await repository.recover()
	await reconcileDanglingRows()
	await recoverUploads()
	await runIngestionLoop(connection)
}

async function runWorker(connection: WorkerConnection): Promise<void> {
	if (!(await acquireWorkerLock(connection))) return
	try {
		await recoverAndRunWorker(connection)
	} finally {
		await unlockWorker(connection)
	}
}

export async function runIngestion(): Promise<void> {
	const connection = await (await import("@/db/client.ts")).sql.reserve()
	try {
		await runWorker(connection)
	} finally {
		connection.release()
	}
}
