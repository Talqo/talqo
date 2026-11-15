import { db, sql as client } from "@/db/client.ts"
import { and, count, eq, gt, inArray, isNull, sql } from "drizzle-orm"
import { union } from "drizzle-orm/pg-core"

import {
	invitation,
	invitationRole,
	permissionGrant,
	role,
	roleAgentPermission,
	rolePermission,
	userRole,
} from "./roles.schema.ts"

type Invitation = typeof invitation.$inferSelect
type NewInvitation = typeof invitation.$inferInsert
type PermissionGrant = typeof permissionGrant.$inferSelect
type NewPermissionGrant = typeof permissionGrant.$inferInsert
export type Role = typeof role.$inferSelect
type RolePermission = typeof rolePermission.$inferSelect

export async function findAgentPermissionsForUsers(
	userIds: Array<string>,
): Promise<Array<{ userId: string; agentId: string; permission: string }>> {
	if (userIds.length === 0) return []
	return db
		.select({
			userId: userRole.userId,
			agentId: roleAgentPermission.agentId,
			permission: roleAgentPermission.permission,
		})
		.from(userRole)
		.innerJoin(roleAgentPermission, eq(userRole.roleId, roleAgentPermission.roleId))
		.where(inArray(userRole.userId, userIds))
}

export async function findAgentPermissionsOfRoles(
	roleIds: Array<string>,
): Promise<Array<{ roleId: string; agentId: string; permission: string }>> {
	if (roleIds.length === 0) return []
	return db.select().from(roleAgentPermission).where(inArray(roleAgentPermission.roleId, roleIds))
}

export async function findRoleAgentPermissions(
	roleId: string,
	agentId: string,
): Promise<Array<{ permission: string }>> {
	return db
		.select({ permission: roleAgentPermission.permission })
		.from(roleAgentPermission)
		.where(and(eq(roleAgentPermission.roleId, roleId), eq(roleAgentPermission.agentId, agentId)))
}

export async function replaceRoleAgentPermissions(
	roleId: string,
	agentId: string,
	permissions: ReadonlyArray<string>,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.delete(roleAgentPermission)
			.where(and(eq(roleAgentPermission.agentId, agentId), eq(roleAgentPermission.roleId, roleId)))
		if (permissions.length > 0)
			await tx.insert(roleAgentPermission).values(permissions.map((permission) => ({ agentId, roleId, permission })))
	})
}

export async function grantNewAgentAccess(agentId: string): Promise<void> {
	await db
		.insert(roleAgentPermission)
		.select(
			db
				.select({
					roleId: rolePermission.roleId,
					agentId: sql<string>`${agentId}`.as("agent_id"),
					permission: sql<string>`'agents:manage'`.as("permission"),
				})
				.from(rolePermission)
				.where(eq(rolePermission.permission, "agents:create")),
		)
		.onConflictDoNothing()
}

let accessChanges = Promise.resolve()

// Queue locally so waiting for the deployment-wide lock cannot exhaust the main connection pool.
export function withAccessLock<T>(change: () => Promise<T>): Promise<T> {
	const pending = accessChanges.then(async () => {
		const connection = await client.reserve()
		try {
			await connection`SELECT pg_advisory_lock(hashtextextended('talqo:access-management', 0))`
			try {
				return await change()
			} finally {
				await connection`SELECT pg_advisory_unlock(hashtextextended('talqo:access-management', 0))`
			}
		} finally {
			connection.release()
		}
	})
	accessChanges = pending.then(
		() => undefined,
		() => undefined,
	)
	return pending
}

export async function adminGrantExists(): Promise<boolean> {
	const [row] = await db
		.select({ id: permissionGrant.id })
		.from(permissionGrant)
		.where(eq(permissionGrant.permission, "admin"))
		.limit(1)
	return row !== undefined
}

export async function insertInvitation(values: NewInvitation, roleIds: Array<string> = []): Promise<Invitation> {
	return db.transaction(async (tx) => {
		const [row] = await tx.insert(invitation).values(values).returning()
		if (!row) throw new Error("insertInvitation: insert returned no row")
		if (roleIds.length > 0) {
			await tx.insert(invitationRole).values(roleIds.map((roleId) => ({ invitationId: row.id, roleId })))
		}
		return row
	})
}

export async function findInvitationRoleIds(invitationId: string): Promise<Array<string>> {
	const rows = await db
		.select({ roleId: invitationRole.roleId })
		.from(invitationRole)
		.where(eq(invitationRole.invitationId, invitationId))
	return rows.map(({ roleId }) => roleId)
}

export async function assignInvitationRoles(invitationId: string, userId: string): Promise<boolean> {
	return db.transaction(async (tx) => {
		// Account self-deletion bypasses the access lock; hold the invitation through assignment.
		const [current] = await tx
			.select({ id: invitation.id })
			.from(invitation)
			.where(eq(invitation.id, invitationId))
			.for("update")
		if (!current) return false
		await tx.insert(userRole).select(
			tx
				.select({ userId: sql<string>`${userId}`.as("user_id"), roleId: invitationRole.roleId })
				.from(invitationRole)
				.where(eq(invitationRole.invitationId, invitationId)),
		)
		return true
	})
}

export async function claimInvitation(tokenHash: string): Promise<Invitation | undefined> {
	// Conditional UPDATE, not read-then-write: Postgres's row lock makes this an atomic single-use claim.
	const [row] = await db
		.update(invitation)
		.set({ redeemedAt: new Date() })
		.where(
			and(eq(invitation.tokenHash, tokenHash), isNull(invitation.redeemedAt), gt(invitation.expiresAt, new Date())),
		)
		.returning()
	return row
}

export async function unclaimInvitation(id: string): Promise<void> {
	await db.update(invitation).set({ redeemedAt: null }).where(eq(invitation.id, id))
}

export async function insertPermissionGrant(values: NewPermissionGrant): Promise<PermissionGrant> {
	const [row] = await db.insert(permissionGrant).values(values).returning()
	if (!row) throw new Error("insertPermissionGrant: insert returned no row")
	return row
}

export async function findPermissionsForUsers(
	userIds: Array<string>,
): Promise<Array<{ userId: string; permission: string }>> {
	if (userIds.length === 0) return []
	return union(
		db
			.select({ userId: permissionGrant.userId, permission: permissionGrant.permission })
			.from(permissionGrant)
			.where(inArray(permissionGrant.userId, userIds)),
		db
			.select({ userId: userRole.userId, permission: rolePermission.permission })
			.from(userRole)
			.innerJoin(rolePermission, eq(rolePermission.roleId, userRole.roleId))
			.where(inArray(userRole.userId, userIds)),
	)
}

export async function findRoles(): Promise<Array<Role>> {
	return db
		.select()
		.from(role)
		.orderBy(sql`lower(${role.name})`)
}

export async function findRoleById(id: string): Promise<Role | undefined> {
	const [row] = await db.select().from(role).where(eq(role.id, id)).limit(1)
	return row
}

export async function findRolesByIds(ids: Array<string>): Promise<Array<Role>> {
	if (ids.length === 0) return []
	return db.select().from(role).where(inArray(role.id, ids))
}

export async function findPermissionsOfRoles(roleIds: Array<string>): Promise<Array<RolePermission>> {
	if (roleIds.length === 0) return []
	return db.select().from(rolePermission).where(inArray(rolePermission.roleId, roleIds))
}

export async function countMembersByRole(
	roleIds: Array<string>,
): Promise<Array<{ memberCount: number; roleId: string }>> {
	if (roleIds.length === 0) return []
	return db
		.select({ roleId: userRole.roleId, memberCount: count() })
		.from(userRole)
		.where(inArray(userRole.roleId, roleIds))
		.groupBy(userRole.roleId)
}

export async function findRolesOfUser(userId: string): Promise<Array<Pick<Role, "id" | "name">>> {
	return (await findRolesOfUsers([userId])).map(({ id, name }) => ({ id, name }))
}

export async function findRolesOfUsers(
	userIds: Array<string>,
): Promise<Array<{ userId: string; id: string; name: string }>> {
	if (userIds.length === 0) return []
	return db
		.select({ userId: userRole.userId, id: role.id, name: role.name })
		.from(userRole)
		.innerJoin(role, eq(role.id, userRole.roleId))
		.where(inArray(userRole.userId, userIds))
		.orderBy(sql`lower(${role.name})`)
}

// Role and permissions atomically: a permission failure must not leave a bare role.
export async function insertRoleWithPermissions(
	values: { id: string; name: string },
	permissions: Array<string>,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.insert(role).values(values)
		if (permissions.length > 0) {
			await tx.insert(rolePermission).values(permissions.map((permission) => ({ roleId: values.id, permission })))
		}
	})
}

export async function updateRoleWithPermissions(
	id: string,
	name: string,
	permissions: Array<string>,
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const updated = await tx.update(role).set({ name }).where(eq(role.id, id)).returning({ id: role.id })
		if (updated.length === 0) return false
		await tx.delete(rolePermission).where(eq(rolePermission.roleId, id))
		if (permissions.length > 0) {
			await tx.insert(rolePermission).values(permissions.map((permission) => ({ roleId: id, permission })))
		}
		return true
	})
}

export async function deleteRoleById(id: string): Promise<boolean> {
	const rows = await db.delete(role).where(eq(role.id, id)).returning({ id: role.id })
	return rows.length > 0
}

export async function replaceUserRoles(userId: string, roleIds: Array<string>): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(userRole).where(eq(userRole.userId, userId))
		if (roleIds.length > 0) {
			await tx.insert(userRole).values(roleIds.map((roleId) => ({ userId, roleId })))
		}
	})
}
