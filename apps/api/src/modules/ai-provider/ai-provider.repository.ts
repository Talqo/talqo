import { db } from "@/db/client.ts"
import { and, eq, sql } from "drizzle-orm"

import type { StoredConfiguration, StoredConnection } from "./ai-provider.types.ts"

import { aiProviderConnections, aiProviderSelections, aiProviderSettings } from "./ai-provider.schema.ts"

export async function listConnections(): Promise<Array<StoredConnection>> {
	return db.select().from(aiProviderConnections).orderBy(aiProviderConnections.createdAt, aiProviderConnections.id)
}

export async function findConnection(id: string): Promise<StoredConnection | undefined> {
	const [row] = await db.select().from(aiProviderConnections).where(eq(aiProviderConnections.id, id))
	return row
}

export async function createConnection(connection: StoredConnection): Promise<StoredConnection> {
	const [row] = await db.insert(aiProviderConnections).values(connection).returning()
	if (!row) throw new Error("Connection insert returned no record")
	return row
}

export async function upsertConnection(connection: StoredConnection): Promise<StoredConnection> {
	const [row] = await db
		.insert(aiProviderConnections)
		.values(connection)
		.onConflictDoUpdate({
			target: aiProviderConnections.id,
			set: {
				name: connection.name,
				providerId: connection.providerId,
				authMode: connection.authMode,
				settings: connection.settings,
				credentials: connection.credentials,
				concurrencyLimit: connection.concurrencyLimit,
				revision: sql`${aiProviderConnections.revision} + 1`,
				updatedAt: new Date(),
			},
		})
		.returning()
	if (!row) throw new Error("Connection upsert returned no record")
	return row
}

export async function updateConnection(
	connection: StoredConnection,
	expectedRevision: number,
): Promise<StoredConnection | undefined> {
	const [row] = await db
		.update(aiProviderConnections)
		.set({ ...connection, revision: expectedRevision + 1, updatedAt: new Date() })
		.where(and(eq(aiProviderConnections.id, connection.id), eq(aiProviderConnections.revision, expectedRevision)))
		.returning()
	return row
}

// Selection saves and deletes share this lock, including the first settings save.
async function lockConfiguration(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
	await tx.execute(sql`select pg_advisory_xact_lock(894731260)`)
}

export async function removeConnection(id: string, expectedRevision: number) {
	return db.transaction(async (tx) => {
		await lockConfiguration(tx)
		const references = await tx
			.select({ role: aiProviderSelections.role })
			.from(aiProviderSelections)
			.where(eq(aiProviderSelections.connectionId, id))
		if (references.length) return { references: references.map(({ role }) => role) }
		const [deleted] = await tx
			.delete(aiProviderConnections)
			.where(and(eq(aiProviderConnections.id, id), eq(aiProviderConnections.revision, expectedRevision)))
			.returning()
		return { deleted: !!deleted }
	})
}

export async function find(): Promise<StoredConfiguration> {
	// A repeatable-read snapshot keeps the revision and its selections on the same version without blocking writers.
	return db.transaction(
		async (tx) => {
			const [settings] = await tx.select().from(aiProviderSettings)
			const selections = await tx.select().from(aiProviderSelections)
			const selection = (role: "text" | "embedding" | "smallText") => {
				const row = selections.find((item) => item.role === role)
				return row
					? { connectionId: row.connectionId, modelId: row.modelId, reasoningEffort: row.reasoningEffort }
					: null
			}
			return {
				revision: settings?.revision ?? 0,
				text: selection("text"),
				embedding: selection("embedding"),
				smallText: selection("smallText"),
			}
		},
		{ isolationLevel: "repeatable read" },
	)
}

export async function save(configuration: StoredConfiguration, expectedRevision: number) {
	return db.transaction(async (tx) => {
		await lockConfiguration(tx)
		const [settings] = await tx.select().from(aiProviderSettings)
		if ((settings?.revision ?? 0) !== expectedRevision) return undefined
		const selections = (["text", "embedding", "smallText"] as const).flatMap((role) => {
			const selection = configuration[role]
			return selection ? [{ role, ...selection }] : []
		})
		const connections = await tx.select().from(aiProviderConnections)
		for (const selection of selections) {
			const connection = connections.find(({ id }) => id === selection.connectionId)
			if (!connection) return undefined
		}
		await tx
			.insert(aiProviderSettings)
			.values({ id: "singleton", revision: expectedRevision + 1 })
			.onConflictDoUpdate({ target: aiProviderSettings.id, set: { revision: expectedRevision + 1 } })
		await tx.delete(aiProviderSelections)
		if (selections.length) await tx.insert(aiProviderSelections).values(selections)
		return { ...configuration, revision: expectedRevision + 1 }
	})
}
