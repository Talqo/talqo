import { app } from "@/app.ts"
import { env } from "@/config/env.ts"
import { sql } from "@/db/client.ts"
import * as agent from "@/modules/agent/agent.service.ts"
import * as aiProvider from "@/modules/ai-provider/ai-provider.service.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import { createAdminSession, DEFAULT_PASSWORD, giveRole, login, testAdminId, uniqueUsername } from "@/test-helpers.ts"
import { afterAll, beforeEach, describe, expect, it, spyOn } from "bun:test"
import * as fs from "node:fs/promises"
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import * as repository from "./knowledge-base.repository.ts"
import {
	addWebsite as addWebsiteSource,
	deleteWebsite as deleteWebsiteSource,
	listWebsites as listWebsiteSources,
	MAX_FILE_SIZE_BYTES,
	reconcileDanglingRows,
	refreshWebsite as refreshWebsiteSource,
	rename as renameUploadFile,
	runIngestion,
	searchKnowledge,
	upload as uploadFile,
} from "./knowledge-base.service.ts"

const LARGE_UPLOAD_BYTES = 300_000

// Integration uploads must not fall back to a directory inside src/.
const UPLOAD_ROOT = process.env.TALQO_UPLOAD_DIR
if (!UPLOAD_ROOT) throw new Error("TALQO_UPLOAD_DIR must be set; run via bun run test:integration")

async function createReaderSession(agentId?: string): Promise<{ id: string; cookie: string }> {
	const username = uniqueUsername()
	const member = await identity.createUser({ username, password: DEFAULT_PASSWORD })
	await giveRole(member.id, ["agents:read"], agentId ? [agentId] : undefined)
	return { id: member.id, cookie: await login(username) }
}

async function createAgent(cookie: string, name: string): Promise<string> {
	const response = await app.request("/api/agents", {
		method: "POST",
		headers: { Cookie: cookie, "Content-Type": "application/json" },
		body: JSON.stringify({ name, systemPrompt: "Prompt", wordBlacklist: [] }),
	})
	expect(response.status).toBe(201)
	const { agent: created } = (await response.json()) as { agent: { id: string } }
	return created.id
}

function upload(cookie: string, agentId: string, name = "a.md", contents = "hello") {
	const form = new FormData()
	form.append("file", new File([contents], name, { type: "text/markdown" }))
	return app.request(`/api/agents/${agentId}/files`, { method: "POST", headers: { Cookie: cookie }, body: form })
}

function addWebsite(cookie: string, agentId: string, url: string) {
	return app.request(`/api/agents/${agentId}/websites`, {
		method: "POST",
		headers: { Cookie: cookie, "Content-Type": "application/json" },
		body: JSON.stringify({ url }),
	})
}

function websiteOperation(cookie: string, agentId: string, websiteId: string, method: "DELETE" | "POST", suffix = "") {
	return app.request(`/api/agents/${agentId}/websites/${websiteId}${suffix}`, {
		method,
		headers: { Cookie: cookie },
	})
}

async function expectProblem(response: Response, status: number, code: string) {
	expect(response.status).toBe(status)
	expect(response.headers.get("Content-Type")).toBe("application/problem+json")
	expect(await response.json()).toEqual({ code, type: `https://docs.talqo.chat/problems#${code}` })
}

beforeEach(async () => {
	await sql`TRUNCATE TABLE blacklist_word, agent, permission_grant, invitation, session, "user" CASCADE`
	await rm(UPLOAD_ROOT, { force: true, recursive: true })
})

afterAll(async () => {
	await rm(UPLOAD_ROOT, { force: true, recursive: true })
})

async function createOwner(name: string) {
	return agent.createAgent({ name: `${name} ${crypto.randomUUID()}`, systemPrompt: "Answer", wordBlacklist: [] })
}

describe("knowledge embeddings", () => {
	it("keeps the original path until the ingestion read finishes", async () => {
		const owner = await createOwner("Concurrent rename")
		await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)
		const job = await repository.claim("rename-key")
		if (!job) throw new Error("Expected an ingestion job")
		const reading = Promise.withResolvers<void>()
		const releaseRead = Promise.withResolvers<void>()
		const snapshot = repository.readForIngestion(job, async (name) => {
			reading.resolve()
			await releaseRead.promise
			return readFile(join(UPLOAD_ROOT, owner.id, name))
		})
		await reading.promise
		let renameFinished = false
		const renaming = renameUploadFile(owner.id, "guide.md", "renamed.md").finally(() => {
			renameFinished = true
		})
		try {
			const deadline = Date.now() + 2000
			while (true) {
				const [activity] = await sql<Array<{ blocked: boolean }>>`
					SELECT EXISTS (
						SELECT 1 FROM pg_stat_activity AS activity JOIN pg_locks AS locks USING (pid)
						WHERE activity.datname = current_database() AND activity.wait_event_type = 'Lock'
						AND locks.relation = 'agent_file'::regclass
					) AS blocked`
				if (activity?.blocked) break
				if (renameFinished || Date.now() > deadline) throw new Error("Rename did not wait for the ingestion read")
				await Bun.sleep(5)
			}
			expect(await readFile(join(UPLOAD_ROOT, owner.id, "guide.md"), "utf8")).toBe("content")
		} finally {
			releaseRead.resolve()
			await Promise.allSettled([snapshot, renaming])
		}
		expect(await snapshot).toEqual({ name: "guide.md", data: Buffer.from("content") })
		expect((await renaming).embeddingStatus).toBe("processing")
		await repository.complete(job, "rename-key", [{ text: "content", embedding: [1, 0, 0] }])
		expect((await repository.statuses(owner.id)).get("renamed.md")?.status).toBe("ready")
	})

	it("retains failed state and refuses to reclaim it without a retry", async () => {
		const claimKey = `test-fail-${crypto.randomUUID()}`
		const owner = await createOwner("Knowledge")
		try {
			await repository.enqueue(owner.id, "guide.md")
			const first = await repository.claim(claimKey)
			expect(first?.name).toBe("guide.md")
			if (!first) throw new Error("Expected an ingestion job")
			await repository.fail(first, "provider-error")
			await repository.reindexChanged(claimKey)
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("failed")
			expect(await repository.claim(claimKey)).toBeUndefined()
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("retries a failed file and stores its vectors atomically", async () => {
		const claimKey = `test-retry-${crypto.randomUUID()}`
		const owner = await createOwner("Knowledge")
		try {
			await repository.enqueue(owner.id, "guide.md")
			const first = await repository.claim(claimKey)
			if (!first) throw new Error("Expected an ingestion job")
			await repository.fail(first, "provider-error")
			await repository.retry(owner.id, "guide.md")
			const retried = await repository.claim(claimKey)
			if (!retried) throw new Error("Expected a retried job")
			await repository.complete(retried, claimKey, [{ text: "First section", embedding: [0.1, 0.2, 0.3] }])
			const chunks = await sql<Array<{ text: string; embedding: string }>>`
				SELECT c.text, c.embedding::text AS embedding FROM agent_file_chunk c
				JOIN agent_file f ON f.id = c.file_id WHERE f.agent_id = ${owner.id}`
			expect(chunks.map(({ text, embedding }) => ({ text, embedding }))).toEqual([
				{ text: "First section", embedding: "[0.1,0.2,0.3]" },
			])
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("requeues files when the embedding model changes and fences the stale completion", async () => {
		const firstKey = `test-model-a-${crypto.randomUUID()}`
		const secondKey = `test-model-b-${crypto.randomUUID()}`
		const owner = await createOwner("Knowledge")
		try {
			await repository.enqueue(owner.id, "guide.md")
			const first = await repository.claim(firstKey)
			if (!first) throw new Error("Expected an ingestion job")
			await repository.complete(first, firstKey, [{ text: "First section", embedding: [0.1, 0.2, 0.3] }])
			await repository.reindexChanged(secondKey)
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("pending")
			const changed = await repository.claim(secondKey)
			if (!changed) throw new Error("Expected a model-change job")
			await repository.complete(first, firstKey, [{ text: "Stale", embedding: [1, 2, 3] }])
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("processing")
			await repository.complete(changed, secondKey, [{ text: "New", embedding: [3, 2, 1] }])
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("ready")
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("recovers processing files after a restart and fences the stale worker", async () => {
		const claimKey = `test-recover-${crypto.randomUUID()}`
		const owner = await createOwner("Knowledge")
		try {
			await repository.enqueue(owner.id, "guide.md")
			const interrupted = await repository.claim(claimKey)
			if (!interrupted) throw new Error("Expected a job before restart")
			await repository.recover()
			const recovered = await repository.claim(claimKey)
			if (!recovered) throw new Error("Expected a recovered job")
			await repository.complete(interrupted, claimKey, [{ text: "Old worker", embedding: [9, 9, 9] }])
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("processing")
			await repository.complete(recovered, claimKey, [{ text: "Recovered", embedding: [4, 5, 6] }])
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("ready")
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("removes ready rows whose backing file disappeared and stops returning their chunks", async () => {
		const owner = await createOwner("Recovery")
		try {
			await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)
			const job = await repository.claim("recovery-key")
			if (!job) throw new Error("Expected an ingestion job")
			await repository.complete(job, "recovery-key", [{ text: "orphaned", embedding: [1, 0, 0] }])
			expect(await repository.search(owner.id, [1, 0, 0], "recovery-key", 5)).toEqual(["orphaned"])

			await rm(join(UPLOAD_ROOT, owner.id, "guide.md"))
			await reconcileDanglingRows()

			expect(await repository.statuses(owner.id)).toEqual(new Map())
			expect(
				(
					await sql<
						Array<{ file_id: string }>
					>`SELECT c.file_id FROM agent_file_chunk c JOIN agent_file f ON f.id = c.file_id
				WHERE f.agent_id = ${owner.id}`
				).length,
			).toBe(0)
			expect(await searchKnowledge(owner.id, "question")).toEqual([])
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("skips the recovery sweep when the uploads root itself is missing", async () => {
		const owner = await createOwner("Recovery")
		try {
			await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)

			await rm(UPLOAD_ROOT, { recursive: true, force: true })
			await reconcileDanglingRows()
			expect((await repository.statuses(owner.id)).has("guide.md")).toBe(true)

			await mkdir(UPLOAD_ROOT, { recursive: true })
			await reconcileDanglingRows()
			expect(await repository.statuses(owner.id)).toEqual(new Map())
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("searches ready chunks by similarity within the agent and model key", async () => {
		const owner = await createOwner("Search")
		const other = await createOwner("Search")
		try {
			await repository.enqueue(owner.id, "guide.md")
			const job = await repository.claim("key-a")
			if (!job) throw new Error("Expected an ingestion job")
			await repository.complete(job, "key-a", [
				{ text: "apples", embedding: [1, 0, 0] },
				{ text: "bananas", embedding: [0, 1, 0] },
			])
			await repository.enqueue(other.id, "other.md")
			const otherJob = await repository.claim("key-a")
			if (!otherJob) throw new Error("Expected another ingestion job")
			await repository.complete(otherJob, "key-a", [{ text: "other agent", embedding: [1, 0, 0] }])
			expect(await repository.search(owner.id, [1, 0, 0], "key-a", 5)).toEqual(["apples", "bananas"])
			expect(await repository.search(owner.id, [1, 0, 0], "key-a", 1)).toEqual(["apples"])
			expect(await repository.search(owner.id, [1, 0, 0], "key-b", 5)).toEqual([])
		} finally {
			await agent.deleteAgent(owner.id)
			await agent.deleteAgent(other.id)
		}
	})

	it("skips the embedding provider when the agent has no ready files", async () => {
		const owner = await createOwner("Empty")
		const prepare = spyOn(aiProvider, "prepareEmbeddingOperation")
		try {
			await repository.enqueue(owner.id, "pending.md")
			expect(await searchKnowledge(owner.id, "question")).toEqual([])
			expect(prepare).not.toHaveBeenCalled()
		} finally {
			prepare.mockRestore()
			await agent.deleteAgent(owner.id)
		}
	})
})

function redirectDoclingFetch(doclingUrl: URL, stubUrl: URL) {
	const originalFetch = globalThis.fetch
	return spyOn(globalThis, "fetch").mockImplementation(
		Object.assign(
			(input: string | URL | Request, init?: RequestInit) => {
				const url = input instanceof Request ? new URL(input.url) : new URL(input)
				// Only the configured Docling origin moves to the stub; embedding calls keep their real provider.
				return originalFetch(
					url.origin === doclingUrl.origin ? new URL(`${url.pathname}${url.search}`, stubUrl) : input,
					init,
				)
			},
			{ preconnect: originalFetch.preconnect },
		),
	)
}

type SaveConfigurationInput = Parameters<typeof aiProvider.saveConfiguration>[0]
function providerConfiguration(
	textConnectionId: string,
	embeddingConnectionId: string,
	modelId: string,
): Omit<SaveConfigurationInput, "expectedRevision"> {
	return {
		text: { connectionId: textConnectionId, modelId: "gpt-5-mini", reasoningEffort: null },
		embedding: { connectionId: embeddingConnectionId, modelId, reasoningEffort: null },
		smallText: null,
	}
}

async function runOneIngestionBatch(): Promise<void> {
	const stop = new Error("stop the worker after the first batch")
	const sleep = spyOn(Bun, "sleep").mockRejectedValue(stop)
	try {
		await expect(runIngestion()).rejects.toBe(stop)
	} finally {
		sleep.mockRestore()
	}
}

describe("ingestion worker", () => {
	it.each(["none", "before-read", "embedding"] as const)(
		"recovers uploads and embeds once with rename at %s",
		async (renameAt) => {
			const doclingUrl = new URL(env.TALQO_DOCLING_URL)
			const owner = await createOwner("Worker")
			let chunkRequests = 0
			let embeddingRequests = 0
			let renamedStatus: string | undefined
			const renameUpload = async () => {
				renamedStatus = (await renameUploadFile(owner.id, "guide.md", "renamed.md")).embeddingStatus
			}
			const originalClaim = repository.claim
			const claimSpy = spyOn(repository, "claim").mockImplementation(async (key) => {
				const job = await originalClaim(key)
				if (job?.name === "guide.md" && renameAt === "before-read") await renameUpload()
				return job
			})
			const stub = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(request) {
					const { pathname } = new URL(request.url)
					if (pathname === "/v1/chunk/hybrid/file/async") {
						chunkRequests += 1
						return Response.json({ task_id: "task-1" })
					}
					if (pathname === "/v1/status/poll/task-1") return Response.json({ task_status: "success" })
					if (pathname === "/v1/result/task-1") return Response.json({ chunks: [{ text: "Worker ingested content" }] })
					if (pathname === "/v1/embeddings") {
						embeddingRequests += 1
						if (renameAt === "embedding" && embeddingRequests === 1) await renameUpload()
						return Response.json({ data: [{ embedding: [1, 0, 0] }] })
					}
					return new Response("not found", { status: 404 })
				},
			})
			const fetchSpy = redirectDoclingFetch(doclingUrl, stub.url)
			const orphanAgentId = crypto.randomUUID()
			await mkdir(join(UPLOAD_ROOT, orphanAgentId), { recursive: true })
			await writeFile(join(UPLOAD_ROOT, orphanAgentId, "orphan.md"), "orphan")
			const textConnection = await aiProvider.createConnection({
				name: "Text",
				providerId: "openai",
				authMode: "static",
				settings: {},
				credentials: { apiKey: "sk-text" },
				concurrencyLimit: 10,
			})
			const embeddingConnection = await aiProvider.createConnection({
				name: "Embedding",
				providerId: "openai-compatible",
				authMode: "static",
				settings: { baseURL: `${stub.url.origin}/v1` },
				credentials: { apiKey: "sk-embedding" },
				concurrencyLimit: 10,
			})
			await aiProvider.saveConfiguration({
				expectedRevision: 0,
				...providerConfiguration(textConnection.id, embeddingConnection.id, "test-embedding"),
			})
			await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)

			try {
				await runOneIngestionBatch()
				const name = renameAt === "none" ? "guide.md" : "renamed.md"
				expect((await repository.statuses(owner.id)).get(name)?.status).toBe("ready")
				expect(chunkRequests).toBe(1)
				expect(embeddingRequests).toBe(1)
				expect(renamedStatus).toBe(renameAt === "none" ? undefined : "processing")
				// name is the final path in every mode (guide.md unless renamed), so this read is unconditional.
				expect(await readFile(join(UPLOAD_ROOT, owner.id, name), "utf8")).toBe("content")
				expect(await searchKnowledge(owner.id, "content")).toEqual(["Worker ingested content"])
			} finally {
				claimSpy.mockRestore()
				fetchSpy.mockRestore()
				await stub.stop(true)
				await sql`TRUNCATE ai_provider_selections, ai_provider_settings, ai_provider_connections`
				await agent.deleteAgent(owner.id)
				await rm(join(UPLOAD_ROOT, orphanAgentId), { recursive: true, force: true })
			}
		},
	)
	it("stops the batch when the embedding model changes before completion", async () => {
		const doclingUrl = new URL(env.TALQO_DOCLING_URL)
		let chunkRequests = 0
		let embeddingRequests = 0
		const stub = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				const { pathname } = new URL(request.url)
				if (pathname === "/v1/chunk/hybrid/file/async") {
					chunkRequests += 1
					return chunkRequests === 1
						? Response.json({ task_id: "task-1" })
						: new Response("unexpected second conversion", { status: 500 })
				}
				if (pathname === "/v1/status/poll/task-1") return Response.json({ task_status: "success" })
				if (pathname === "/v1/result/task-1") return Response.json({ chunks: [{ text: "Changed model content" }] })
				if (pathname === "/v1/embeddings") {
					embeddingRequests += 1
					if (embeddingRequests === 1) {
						await aiProvider.saveConfiguration({
							expectedRevision: 1,
							...providerConfiguration(textConnection.id, embeddingConnection.id, "model-b"),
						})
					}
					return Response.json({ data: [{ embedding: [1, 0, 0] }] })
				}
				return new Response("not found", { status: 404 })
			},
		})
		const fetchSpy = redirectDoclingFetch(doclingUrl, stub.url)
		const owner = await createOwner("Worker")
		const textConnection = await aiProvider.createConnection({
			name: "Text",
			providerId: "openai",
			authMode: "static",
			settings: {},
			credentials: { apiKey: "sk-text" },
			concurrencyLimit: 10,
		})
		const embeddingConnection = await aiProvider.createConnection({
			name: "Embedding",
			providerId: "openai-compatible",
			authMode: "static",
			settings: { baseURL: `${stub.url.origin}/v1` },
			credentials: { apiKey: "sk-embedding" },
			concurrencyLimit: 10,
		})
		try {
			await aiProvider.saveConfiguration({
				expectedRevision: 0,
				...providerConfiguration(textConnection.id, embeddingConnection.id, "model-a"),
			})
			await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)

			await runOneIngestionBatch()
			expect(chunkRequests).toBe(1)
			expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("pending")
		} finally {
			fetchSpy.mockRestore()
			await stub.stop(true)
			await sql`TRUNCATE ai_provider_selections, ai_provider_settings, ai_provider_connections`
			await agent.deleteAgent(owner.id)
		}
	})
})

describe("agent knowledge files", () => {
	it("keeps the original file and job when renamed-file metadata cannot be read", async () => {
		const owner = await createOwner("Rename failure")
		await uploadFile(owner.id, "guide.md", new TextEncoder().encode("content").buffer)
		const job = await repository.claim("rename-key")
		if (!job) throw new Error("Expected an ingestion job")
		const failure = Object.assign(new Error("metadata read failed"), { code: "ENOENT" })
		const originalStat = fs.stat
		const target = join(UPLOAD_ROOT, owner.id, "renamed.md")
		const statSpy = spyOn(fs, "stat").mockImplementation(
			new Proxy(originalStat, {
				apply(readStat, _receiver, args: Parameters<typeof fs.stat>) {
					if (args[0] === target) return Promise.reject(failure)
					return readStat(...args)
				},
			}),
		)
		try {
			await expect(renameUploadFile(owner.id, "guide.md", "renamed.md")).rejects.toBe(failure)
		} finally {
			statSpy.mockRestore()
		}
		expect(await readdir(join(UPLOAD_ROOT, owner.id))).toEqual(["guide.md"])
		expect(await readFile(join(UPLOAD_ROOT, owner.id, "guide.md"), "utf8")).toBe("content")
		await repository.complete(job, "rename-key", [{ text: "content", embedding: [1, 0, 0] }])
		expect((await repository.statuses(owner.id)).get("guide.md")?.status).toBe("ready")
	})

	it("exposes pending ingestion and lets an operator retry only failed files", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Retry files")
		const uploaded = await upload(cookie, agentId)
		expect(uploaded.status).toBe(201)
		expect(((await uploaded.json()) as { file: { embeddingStatus: string } }).file.embeddingStatus).toBe("pending")
		const retryUrl = `/api/agents/${agentId}/files/a.md/retry`
		await expectProblem(
			await app.request(retryUrl, { method: "POST", headers: { Cookie: cookie } }),
			409,
			"agent-file-not-retryable",
		)
		await sql`UPDATE agent_file SET status = 'failed', error = 'provider-error' WHERE agent_id = ${agentId}`
		const listed = await app.request(`/api/agents/${agentId}/files`, { headers: { Cookie: cookie } })
		expect(
			((await listed.json()) as { files: Array<{ embeddingStatus: string; embeddingError: string | null }> }).files[0],
		).toMatchObject({
			embeddingStatus: "failed",
			embeddingError: "provider-error",
		})
		expect((await app.request(retryUrl, { method: "POST", headers: { Cookie: cookie } })).status).toBe(204)
		const queued = await app.request(`/api/agents/${agentId}/files`, { headers: { Cookie: cookie } })
		expect(((await queued.json()) as { files: Array<{ embeddingStatus: string }> }).files[0]?.embeddingStatus).toBe(
			"pending",
		)
	})

	it("uploads, lists, renames, and deletes a file end to end", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Files")

		const uploaded = await upload(cookie, agentId)
		expect(uploaded.status).toBe(201)
		const { file } = (await uploaded.json()) as { file: { name: string; sizeBytes: number; createdAt: string } }
		expect(file.name).toBe("a.md")
		expect(file.sizeBytes).toBe(5)
		expect(await readFile(join(UPLOAD_ROOT, agentId, "a.md"), "utf8")).toBe("hello")

		const listed = await app.request(`/api/agents/${agentId}/files`, { headers: { Cookie: cookie } })
		expect(listed.status).toBe(200)
		const listBody = (await listed.json()) as {
			files: Array<{ name: string; sizeBytes: number; createdAt: string }>
			maxSizeBytes: number
			maxNameLength: number
		}
		expect(listBody.files.map((f) => f.name)).toEqual(["a.md"])
		expect(listBody.maxSizeBytes).toBeGreaterThan(0)

		const renamed = await app.request(`/api/agents/${agentId}/files/a.md`, {
			method: "PATCH",
			headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "renamed" }),
		})
		expect(renamed.status).toBe(200)
		expect(((await renamed.json()) as { file: { name: string } }).file.name).toBe("renamed.md")
		expect(
			(
				await sql<Array<{ name: string; kind: string }>>`SELECT name, kind FROM agent_file WHERE agent_id = ${agentId}`
			).map(({ name, kind }) => ({ name, kind })),
		).toEqual([{ name: "renamed.md", kind: "file" }])

		const removed = await app.request(`/api/agents/${agentId}/files/renamed.md`, {
			method: "DELETE",
			headers: { Cookie: cookie },
		})
		expect(removed.status).toBe(204)
		const after = await app.request(`/api/agents/${agentId}/files`, { headers: { Cookie: cookie } })
		expect(((await after.json()) as { files: Array<unknown> }).files).toEqual([])
		expect((await sql<Array<{ id: string }>>`SELECT id FROM agent_file WHERE agent_id = ${agentId}`).length).toBe(0)
	})

	it("deletes a file whose disk entry is missing and removes its row and chunks", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Ghost delete")
		expect((await upload(cookie, agentId)).status).toBe(201)
		const job = await repository.claim("ghost-key")
		if (!job) throw new Error("Expected an ingestion job")
		await repository.complete(job, "ghost-key", [{ text: "chunk", embedding: [1, 0, 0] }])
		await rm(join(UPLOAD_ROOT, agentId, "a.md"))

		const removed = await app.request(`/api/agents/${agentId}/files/a.md`, {
			method: "DELETE",
			headers: { Cookie: cookie },
		})

		expect(removed.status).toBe(204)
		expect((await sql<Array<{ id: string }>>`SELECT id FROM agent_file WHERE agent_id = ${agentId}`).length).toBe(0)
		expect(
			(
				await sql<
					Array<{ file_id: string }>
				>`SELECT c.file_id FROM agent_file_chunk c JOIN agent_file f ON f.id = c.file_id
					WHERE f.agent_id = ${agentId}`
			).length,
		).toBe(0)
	})

	it("downloads a file with its raw bytes and attachment headers", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Download")
		expect((await upload(cookie, agentId)).status).toBe(201)

		const response = await app.request(`/api/agents/${agentId}/files/a.md`, { headers: { Cookie: cookie } })
		expect(response.status).toBe(200)
		expect(await response.text()).toBe("hello")
		expect(response.headers.get("content-type")).toBe("application/octet-stream")
		const disposition = response.headers.get("content-disposition")
		expect(disposition).toContain("attachment")
		expect(disposition).toContain(`filename="a.md"`)
		expect(disposition).toContain("filename*=UTF-8''a.md")
	})

	it("percent-encodes special characters in the download file name", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Encoding")
		const name = "přehled #1.md"
		const form = new FormData()
		form.append("file", new File(["x"], name, { type: "text/markdown" }))
		const uploaded = await app.request(`/api/agents/${agentId}/files`, {
			method: "POST",
			headers: { Cookie: cookie },
			body: form,
		})
		expect(uploaded.status).toBe(201)

		const response = await app.request(`/api/agents/${agentId}/files/${encodeURIComponent(name)}`, {
			headers: { Cookie: cookie },
		})
		expect(response.status).toBe(200)
		const disposition = response.headers.get("content-disposition")
		expect(disposition).toContain(`filename="p_ehled #1.md"`)
		expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`)
	})

	it("returns 404 when downloading an unknown file", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Missing")
		const response = await app.request(`/api/agents/${agentId}/files/missing.md`, { headers: { Cookie: cookie } })
		await expectProblem(response, 404, "agent-file-not-found")
	})

	it("rejects path traversal through the download file name", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "GetTraversal")
		expect((await upload(cookie, agentId)).status).toBe(201)
		const response = await app.request(`/api/agents/${agentId}/files/..%2Fa.md`, { headers: { Cookie: cookie } })
		await expectProblem(response, 400, "agent-file-invalid")
	})

	it("rejects a duplicate file name with 409", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Dupes")
		expect((await upload(cookie, agentId)).status).toBe(201)
		await expectProblem(await upload(cookie, agentId), 409, "agent-file-name-taken")
	})

	it("removes the stored file when its ingestion row cannot be queued", async () => {
		const missingAgentId = crypto.randomUUID()

		await expect(
			uploadFile(missingAgentId, "guide.md", new TextEncoder().encode("content").buffer),
		).rejects.toMatchObject({ errno: "23503" })
		await expect(stat(join(UPLOAD_ROOT, missingAgentId, "guide.md"))).rejects.toMatchObject({ code: "ENOENT" })
	})

	it("renames a file to its current name without touching its contents", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Same rename")
		expect((await upload(cookie, agentId)).status).toBe(201)

		const response = await app.request(`/api/agents/${agentId}/files/a.md`, {
			method: "PATCH",
			headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "a" }),
		})

		expect(response.status).toBe(200)
		expect(((await response.json()) as { file: { name: string } }).file.name).toBe("a.md")
		expect(await readFile(join(UPLOAD_ROOT, agentId, "a.md"), "utf8")).toBe("hello")
		expect((await sql`SELECT name FROM agent_file WHERE agent_id = ${agentId}`) as Array<{ name: string }>).toEqual([
			{ name: "a.md" },
		])
	})

	it("rejects a rename onto an existing file and keeps both files", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Rename collision")
		expect((await upload(cookie, agentId)).status).toBe(201)
		expect((await upload(cookie, agentId, "b.md", "second")).status).toBe(201)

		const response = await app.request(`/api/agents/${agentId}/files/a.md`, {
			method: "PATCH",
			headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "b" }),
		})

		await expectProblem(response, 409, "agent-file-name-taken")
		expect(await readFile(join(UPLOAD_ROOT, agentId, "a.md"), "utf8")).toBe("hello")
		expect(await readFile(join(UPLOAD_ROOT, agentId, "b.md"), "utf8")).toBe("second")
		expect(
			(
				(await sql`SELECT name FROM agent_file WHERE agent_id = ${agentId} ORDER BY name`) as Array<{ name: string }>
			).map(({ name }) => name),
		).toEqual(["a.md", "b.md"])
	})

	it("returns 404 when renaming a missing file, including a no-op rename", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Rename missing")
		expect((await upload(cookie, agentId)).status).toBe(201)

		const rename = (name: string, target: string) =>
			app.request(`/api/agents/${agentId}/files/${name}`, {
				method: "PATCH",
				headers: { Cookie: cookie, "Content-Type": "application/json" },
				body: JSON.stringify({ name: target }),
			})

		await expectProblem(await rename("missing.md", "missing"), 404, "agent-file-not-found")
		await expectProblem(await rename("missing.md", "renamed"), 404, "agent-file-not-found")
		expect((await readdir(join(UPLOAD_ROOT, agentId))).includes("renamed.md")).toBe(false)
	})

	it("rejects an oversized file with 413 over HTTP", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Oversize")
		const form = new FormData()
		form.append("file", new File([new Uint8Array(MAX_FILE_SIZE_BYTES + 1)], "big.pdf", { type: "application/pdf" }))
		const response = await app.request(`/api/agents/${agentId}/files`, {
			method: "POST",
			headers: { Cookie: cookie },
			body: form,
		})
		await expectProblem(response, 413, "payload-too-large")
	})

	it("accepts a file larger than the JSON body limit", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Large upload")

		const uploaded = await upload(cookie, agentId, "large.md", "x".repeat(LARGE_UPLOAD_BYTES))
		expect(uploaded.status).toBe(201)
		expect(((await uploaded.json()) as { file: { sizeBytes: number } }).file.sizeBytes).toBe(LARGE_UPLOAD_BYTES)
	})

	it("returns 404 when the agent does not exist", async () => {
		const { cookie } = await createAdminSession()
		const response = await app.request(`/api/agents/${crypto.randomUUID()}/files`, { headers: { Cookie: cookie } })
		await expectProblem(response, 404, "agent-not-found")
	})

	it("lets a member with only agents:read list and download files", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Perm")
		expect((await upload(cookie, agentId)).status).toBe(201)
		const { cookie: reader } = await createReaderSession()

		const listed = await app.request(`/api/agents/${agentId}/files`, { headers: { Cookie: reader } })
		const downloaded = await app.request(`/api/agents/${agentId}/files/a.md`, { headers: { Cookie: reader } })

		expect(listed.status).toBe(200)
		expect(downloaded.status).toBe(200)
		expect(await downloaded.text()).toBe("hello")
	})

	it("denies file changes to a member with only agents:read", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Perm")
		const { cookie: reader } = await createReaderSession()

		await expectProblem(await upload(reader, agentId), 403, "permission-denied")
	})

	it("removes the upload directory when the agent is deleted", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Cleanup")
		expect((await upload(cookie, agentId)).status).toBe(201)
		expect((await stat(join(UPLOAD_ROOT, agentId))).isDirectory()).toBe(true)

		const deleted = await app.request(`/api/agents/${agentId}`, { method: "DELETE", headers: { Cookie: cookie } })
		expect(deleted.status).toBe(204)
		await expect(readdir(join(UPLOAD_ROOT, agentId))).rejects.toMatchObject({ code: "ENOENT" })
	})
})

describe("agent knowledge websites", () => {
	it("does not let callers without an agent grant probe or modify websites", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Website actor isolation")
		const outsider = await identity.createUser({ username: uniqueUsername(), password: DEFAULT_PASSWORD })
		const varyingAgentIds = [agentId, crypto.randomUUID()]

		for (const id of varyingAgentIds) {
			await expect(addWebsiteSource({ id: outsider.id }, id, "https://example.com/")).rejects.toMatchObject({
				problemCode: "agent-not-found",
				status: 404,
			})
		}
	})

	it("adds, normalizes, lists, and deduplicates websites with safe validation and permissions", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Websites")
		const created = await addWebsite(cookie, agentId, " HTTPS://Example.COM:443/docs/../guide/#start ")
		expect(created.status).toBe(201)
		const { website } = (await created.json()) as {
			website: { id: string; url: string; embeddingStatus: string; embeddingError: string | null }
		}
		expect(website).toMatchObject({
			url: "https://example.com/guide/",
			embeddingStatus: "pending",
			embeddingError: null,
		})

		const listed = await app.request(`/api/agents/${agentId}/websites`, { headers: { Cookie: cookie } })
		expect(listed.status).toBe(200)
		const listBody = (await listed.json()) as {
			websites: Array<{ id: string; url: string }>
			maxPages: number
		}
		expect(listBody.maxPages).toBe(50)
		expect(listBody.websites).toMatchObject([{ id: website.id, url: "https://example.com/guide/" }])
		await expectProblem(
			await addWebsite(cookie, agentId, "https://example.com/guide/#again"),
			409,
			"agent-website-duplicate",
		)
		await expectProblem(await addWebsite(cookie, agentId, "ftp://example.com/guide"), 400, "agent-website-invalid")
		await expectProblem(await addWebsite(cookie, crypto.randomUUID(), "https://example.com/"), 404, "agent-not-found")
		const missing = crypto.randomUUID()
		await expectProblem(
			await websiteOperation(cookie, agentId, missing, "POST", "/refresh"),
			404,
			"agent-website-not-found",
		)
		await expectProblem(await websiteOperation(cookie, agentId, missing, "DELETE"), 404, "agent-website-not-found")

		const reader = await createReaderSession(agentId)
		expect((await app.request(`/api/agents/${agentId}/websites`, { headers: { Cookie: reader.cookie } })).status).toBe(
			200,
		)
		expect(await listWebsiteSources(reader, agentId)).toMatchObject([{ id: website.id }])
		await expect(addWebsiteSource(reader, agentId, "https://example.com/other")).rejects.toThrow(
			"Missing agents:manage",
		)
		await expect(refreshWebsiteSource(reader, agentId, website.id)).rejects.toThrow("Missing agents:manage")
		await expect(deleteWebsiteSource(reader, agentId, website.id)).rejects.toThrow("Missing agents:manage")
		await expectProblem(await addWebsite(reader.cookie, agentId, "https://example.com/other"), 403, "permission-denied")
		await expectProblem(
			await websiteOperation(reader.cookie, agentId, website.id, "POST", "/refresh"),
			403,
			"permission-denied",
		)
		await expectProblem(await websiteOperation(reader.cookie, agentId, website.id, "DELETE"), 403, "permission-denied")
	})

	it("carries website kind through retry and ready refresh with generation fencing and delete cascade", async () => {
		const { cookie } = await createAdminSession()
		const agentId = await createAgent(cookie, "Website refresh")
		const created = await addWebsite(cookie, agentId, "https://example.com/docs/")
		const { website } = (await created.json()) as { website: { id: string } }
		await expectProblem(
			await websiteOperation(cookie, agentId, website.id, "POST", "/refresh"),
			409,
			"agent-website-not-refreshable",
		)

		const first = await repository.claim("website-key")
		expect(first?.kind).toBe("website")
		if (!first) throw new Error("Expected a website job")
		await repository.fail(first, "website-unreachable")
		expect((await repository.findWebsite(agentId, website.id))?.error).toBe("website-unreachable")

		expect((await websiteOperation(cookie, agentId, website.id, "POST", "/refresh")).status).toBe(204)
		const retried = await repository.claim("website-key")
		if (!retried) throw new Error("Expected a retried website job")
		expect(retried.kind).toBe("website")
		expect(retried.generation).toBeGreaterThan(first.generation)
		await repository.complete(retried, "website-key", [{ text: "first website text", embedding: [1, 0, 0] }])

		expect((await websiteOperation(cookie, agentId, website.id, "POST", "/refresh")).status).toBe(204)
		await repository.complete(retried, "website-key", [{ text: "stale website text", embedding: [1, 0, 0] }])
		expect((await repository.findWebsite(agentId, website.id))?.status).toBe("pending")
		const refreshed = await repository.claim("website-key")
		if (!refreshed) throw new Error("Expected a refreshed website job")
		expect(refreshed.generation).toBeGreaterThan(retried.generation)
		await repository.complete(refreshed, "website-key", [{ text: "refreshed website text", embedding: [1, 0, 0] }])
		expect(await repository.search(agentId, [1, 0, 0], "website-key", 5)).toEqual(["refreshed website text"])

		expect((await websiteOperation(cookie, agentId, website.id, "DELETE")).status).toBe(204)
		expect(await repository.findWebsite(agentId, website.id)).toBeUndefined()
		expect(
			(await sql<Array<{ file_id: string }>>`SELECT file_id FROM agent_file_chunk WHERE file_id = ${website.id}`)
				.length,
		).toBe(0)
	})

	it("keeps website rows during disk reconciliation while removing missing files", async () => {
		const owner = await createOwner("Website recovery")
		try {
			await uploadFile(owner.id, "missing.md", new TextEncoder().encode("content").buffer)
			const website = await addWebsiteSource({ id: await testAdminId() }, owner.id, "https://example.com/guide/")
			await rm(join(UPLOAD_ROOT, owner.id, "missing.md"))

			await reconcileDanglingRows()

			expect(await repository.listWebsites(owner.id)).toMatchObject([
				{ id: website.id, name: "https://example.com/guide/" },
			])
			expect(await repository.statuses(owner.id)).toEqual(new Map())
			expect(
				(await sql<Array<{ id: string }>>`SELECT id FROM agent_file WHERE agent_id = ${owner.id} AND kind = 'file'`)
					.length,
			).toBe(0)
		} finally {
			await agent.deleteAgent(owner.id)
		}
	})

	it("searches website chunks by agent and model, reindexes them, and removes them on delete", async () => {
		const owner = await createOwner("Website search")
		const other = await createOwner("Website search")
		const key = "website-search-a"
		const nextKey = "website-search-b"
		const prepare = spyOn(aiProvider, "prepareEmbeddingOperation")
		try {
			const website = await repository.insertWebsite(owner.id, "https://example.com/guide/")
			await repository.insertWebsite(other.id, "https://example.com/other/")
			const job = await repository.claim(key)
			const otherJob = await repository.claim(key)
			if (!job || !otherJob) throw new Error("Expected website jobs")
			expect(job.kind).toBe("website")
			await repository.complete(job, key, [{ text: "website answer", embedding: [1, 0, 0] }])
			await repository.complete(otherJob, key, [{ text: "other website answer", embedding: [1, 0, 0] }])
			prepare.mockResolvedValue({
				key,
				embed: async () => [1, 0, 0],
			})

			expect(await searchKnowledge(owner.id, "question")).toEqual(["website answer"])
			expect(await repository.search(owner.id, [1, 0, 0], "other-key", 5)).toEqual([])

			await repository.reindexChanged(nextKey)
			expect(await repository.search(owner.id, [1, 0, 0], key, 5)).toEqual([])
			const changed = await repository.claim(nextKey)
			if (!changed) throw new Error("Expected a website model-change job")
			expect(changed.kind).toBe("website")
			prepare.mockResolvedValue({
				key: nextKey,
				embed: async () => [1, 0, 0],
			})
			await repository.complete(changed, nextKey, [{ text: "reindexed website answer", embedding: [1, 0, 0] }])
			expect(await searchKnowledge(owner.id, "question")).toEqual(["reindexed website answer"])

			await deleteWebsiteSource({ id: await testAdminId() }, owner.id, website.id)
			expect(await searchKnowledge(owner.id, "question")).toEqual([])
			expect(
				(await sql<Array<{ file_id: string }>>`SELECT file_id FROM agent_file_chunk WHERE file_id = ${website.id}`)
					.length,
			).toBe(0)
		} finally {
			prepare.mockRestore()
			await agent.deleteAgent(owner.id)
			await agent.deleteAgent(other.id)
		}
	})
})
