import { db } from "@/db/client.ts"
import { and, asc, eq, gt, isNull, lt, or, sql } from "drizzle-orm"

import type { McpServerRow, NewMcpServer } from "./mcp.schema.ts"

import { mcpServer } from "./mcp.schema.ts"

export async function listForAgent(agentId: string): Promise<Array<McpServerRow>> {
	return db
		.select()
		.from(mcpServer)
		.where(and(eq(mcpServer.agentId, agentId), gt(mcpServer.revision, 0)))
		.orderBy(asc(mcpServer.createdAt))
}

/** Revision zero reserves temporary OAuth setup, not a saved connection. */
export async function removeOAuthDrafts(agentId: string, name: string, expiredBefore: Date): Promise<void> {
	await db
		.delete(mcpServer)
		.where(
			and(
				eq(mcpServer.agentId, agentId),
				eq(mcpServer.revision, 0),
				or(sql`lower(${mcpServer.name}) = lower(${name})`, lt(mcpServer.updatedAt, expiredBefore)),
			),
		)
}

export async function removeOAuthDraft(id: string, generation: number): Promise<void> {
	await db
		.delete(mcpServer)
		.where(and(eq(mcpServer.id, id), eq(mcpServer.revision, 0), eq(mcpServer.oauthConfigGeneration, generation)))
}

export async function find(id: string): Promise<McpServerRow | undefined> {
	const [row] = await db.select().from(mcpServer).where(eq(mcpServer.id, id)).limit(1)
	return row
}

export async function insert(values: NewMcpServer): Promise<McpServerRow> {
	const [row] = await db.insert(mcpServer).values(values).returning()
	if (!row) throw new Error("insert: insert returned no row")
	return row
}

export async function update(id: string, patch: Partial<McpServerRow>): Promise<McpServerRow | undefined> {
	const [row] = await db
		.update(mcpServer)
		.set({ ...patch, updatedAt: new Date() })
		.where(eq(mcpServer.id, id))
		.returning()
	return row
}

/** Operator edits are the only writes that bump `revision`; probes and token refreshes must not. */
export async function updateAtRevision(
	id: string,
	patch: Partial<McpServerRow>,
	expectedRevision: number,
	expectedGeneration?: number,
): Promise<McpServerRow | undefined> {
	const conditions = [eq(mcpServer.id, id), eq(mcpServer.revision, expectedRevision)]
	if (expectedGeneration !== undefined) conditions.push(eq(mcpServer.oauthConfigGeneration, expectedGeneration))
	const [row] = await db
		.update(mcpServer)
		.set({ ...patch, revision: expectedRevision + 1, updatedAt: new Date() })
		.where(and(...conditions))
		.returning()
	return row
}

export async function updateOAuth(
	id: string,
	patch: Partial<McpServerRow>,
	generation: number,
	expected: Pick<Partial<McpServerRow>, "revision" | "oauthTokens"> = {},
): Promise<McpServerRow | undefined> {
	const conditions = [eq(mcpServer.id, id), eq(mcpServer.oauthConfigGeneration, generation)]
	if (expected.revision !== undefined) conditions.push(eq(mcpServer.revision, expected.revision))
	if (expected.oauthTokens !== undefined)
		conditions.push(
			expected.oauthTokens === null ? isNull(mcpServer.oauthTokens) : eq(mcpServer.oauthTokens, expected.oauthTokens),
		)
	const [row] = await db
		.update(mcpServer)
		.set({ ...patch, updatedAt: new Date() })
		.where(and(...conditions))
		.returning()
	return row
}

export async function remove(id: string): Promise<void> {
	await db.delete(mcpServer).where(eq(mcpServer.id, id))
}
