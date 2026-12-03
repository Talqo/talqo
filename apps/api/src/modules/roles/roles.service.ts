import type { PublicUser } from "@/modules/identity/identity.service.ts"

import { ApiError, PROBLEM_CODES, type ProblemCode } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import { generateOpaqueToken, hashOpaqueToken } from "@/lib/opaque-token.ts"
import { isForeignKeyViolation, isUniqueViolation } from "@/lib/pg-error.ts"
import * as identity from "@/modules/identity/identity.service.ts"
import { AGENT_MANAGER_ROLE_ID, DEFAULT_ROLE_ID } from "@talqo/shared"

import * as repo from "./roles.repository.ts"

// eslint-disable-next-line no-magic-numbers
const INVITATION_DURATION_MS = 1000 * 60 * 60 * 24 * 7

// Global role permissions; `admin` is held only through the admin grant.
export const GRANTABLE_PERMISSIONS = [
	"users:read",
	"users:manage",
	"roles:manage",
	"ai_provider:manage",
	"agents:create",
] as const
export const AGENT_PERMISSIONS = [
	"stats:read",
	"conversations:read",
	"agents:read",
	"agents:manage",
	"agents:delete",
] as const
export type AgentPermission = (typeof AGENT_PERMISSIONS)[number]
export const PERMISSIONS = ["admin", ...GRANTABLE_PERMISSIONS] as const
export type Permission = (typeof PERMISSIONS)[number]
export type GrantablePermission = (typeof GRANTABLE_PERMISSIONS)[number]

// Named constants for call sites, so authorization checks never depend on hand-typed strings.
export const Permission = {
	Admin: "admin",
	UsersRead: "users:read",
	UsersManage: "users:manage",
	RolesManage: "roles:manage",
	AiProviderManage: "ai_provider:manage",
	AgentsCreate: "agents:create",
} as const satisfies Record<string, Permission>

export const AgentPermission = {
	AgentRead: "agents:read",
	AgentManage: "agents:manage",
	ConversationsRead: "conversations:read",
	StatsRead: "stats:read",
	AgentDelete: "agents:delete",
} as const satisfies Record<string, AgentPermission>

// "admin" is the first entry only for display stability; it implies every other permission.
const IMPLIED_BY: Partial<Record<Permission, Array<Permission>>> = {
	admin: PERMISSIONS.filter((permission) => permission !== "admin"),
	// Mutating grants imply read access to the same capability; keep this a DAG, never a cycle.
	"users:manage": ["users:read"],
	"roles:manage": ["users:read"],
}

function expandPermissions(granted: Array<Permission>): Array<Permission> {
	const effective = new Set<Permission>(granted)
	for (const permission of granted) {
		for (const implied of IMPLIED_BY[permission] ?? []) effective.add(implied)
	}
	return PERMISSIONS.filter((permission) => effective.has(permission))
}

// One permission from the admin grant or from an assigned role.
type PermissionSource = { permission: string }

export function effectivePermissions(sources: Array<PermissionSource>): Array<Permission> {
	const granted = new Set(sources.map(({ permission }) => permission))
	return expandPermissions(PERMISSIONS.filter((permission) => granted.has(permission)))
}

class AdminAlreadyExistsError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.ADMIN_ALREADY_EXISTS, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
class AdminDeletionNotAllowedError extends ApiError {
	constructor() {
		super(PROBLEM_CODES.ADMIN_DELETION_NOT_ALLOWED, HTTP_STATUS.FORBIDDEN)
	}
}
class InvalidInvitationError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.INVALID_INVITATION, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}

export async function hasAdmin(): Promise<boolean> {
	return repo.adminGrantExists()
}

export async function bootstrapAdmin(input: { password: string; username: string }): Promise<PublicUser> {
	if (await repo.adminGrantExists()) {
		throw new AdminAlreadyExistsError("An admin user already exists")
	}

	const user = await identity.createUser(input)
	try {
		await repo.insertPermissionGrant({
			id: crypto.randomUUID(),
			userId: user.id,
			permission: Permission.Admin,
			grantedBy: user.id,
		})
	} catch (error) {
		// A lost bootstrap race must not leave a user with no access occupying the username.
		await identity.deleteUser(user.id)
		if (isUniqueViolation(error)) throw new AdminAlreadyExistsError("An admin user already exists")
		throw error
	}

	return user
}

export async function createInvitation(
	invitedBy: string,
	roleIds: Array<string> = [],
): Promise<{ expiresAt: Date; token: string }> {
	assertUnique(roleIds, "Role ids")
	if (roleIds.length > ROLE_IDS_MAX) throw new InvalidRoleInputError(`At most ${ROLE_IDS_MAX} roles per user`)
	return repo.withAccessLock(async () => {
		await validateInvitationRoles(invitedBy, roleIds)
		const token = generateOpaqueToken()
		const expiresAt = new Date(Date.now() + INVITATION_DURATION_MS)
		await repo.insertInvitation(
			{
				id: crypto.randomUUID(),
				tokenHash: hashOpaqueToken(token),
				invitedBy,
				expiresAt,
			},
			roleIds,
		)
		return { token, expiresAt }
	})
}

async function validateInvitationRoles(invitedBy: string, roleIds: Array<string>): Promise<void> {
	const held = await managementPermissions(invitedBy, Permission.UsersManage)
	if (roleIds.length === 0) return
	if (!held.includes(Permission.RolesManage)) throw new PermissionDeniedError(`Missing ${Permission.RolesManage}`)
	if ((await repo.findRolesByIds(roleIds)).length !== roleIds.length)
		throw new RoleNotFoundError("Invitation role no longer exists")
	requireHeld(held, await permissionsOfRoles(roleIds))
	await requireScopedAuthority(invitedBy, await repo.findAgentPermissionsOfRoles(roleIds))
}

export async function redeemInvitation(input: {
	password: string
	token: string
	username: string
}): Promise<PublicUser> {
	return repo.withAccessLock(async () => {
		const claimed = await repo.claimInvitation(hashOpaqueToken(input.token))
		if (!claimed) throw new InvalidInvitationError("Invitation is invalid, expired, or already used")

		try {
			const roleIds = await repo.findInvitationRoleIds(claimed.id)
			try {
				await validateInvitationRoles(claimed.invitedBy, roleIds)
			} catch (error) {
				if (error instanceof ApiError)
					throw new InvalidInvitationError("Invitation access is no longer available", { cause: error })
				throw error
			}
			const user = await identity.createUser({ username: input.username, password: input.password })
			try {
				if (!(await repo.assignInvitationRoles(claimed.id, user.id))) {
					throw new InvalidInvitationError("Invitation was deleted during acceptance")
				}
			} catch (error) {
				await identity.deleteUser(user.id)
				throw error
			}
			return user
		} catch (error) {
			// A recoverable failure (e.g. username taken) shouldn't burn a single-use invite --
			// give the same link back its claim so the invitee can retry with a different username.
			await repo.unclaimInvitation(claimed.id)
			throw error
		}
	})
}

// Fetched fresh on every call, never cached, so a removed role denies the next request (ADR-0008/0009).
export async function listEffectivePermissions(userId: string): Promise<Array<Permission>> {
	return effectivePermissions(await repo.findPermissionsForUsers([userId]))
}

export async function listAssignedRoles(userId: string): Promise<Array<RoleSummary>> {
	return repo.findRolesOfUser(userId)
}

export function effectiveAgentPermissions(permissions: ReadonlyArray<string>): Array<AgentPermission> {
	const held = new Set(permissions)
	if (held.has(AgentPermission.AgentManage) || held.has(AgentPermission.AgentDelete))
		held.add(AgentPermission.AgentRead)
	return AGENT_PERMISSIONS.filter((permission) => held.has(permission))
}

export async function listAgentPermissions(userId: string, agentId: string): Promise<Array<AgentPermission>> {
	const access = await agentPermissionsById(userId)
	return access === "all" ? [...AGENT_PERMISSIONS] : (access.get(agentId) ?? [])
}

export async function agentPermissionsById(userId: string): Promise<Map<string, Array<AgentPermission>> | "all"> {
	const held = await listEffectivePermissions(userId)
	if (held.includes(Permission.Admin) || held.includes(Permission.AgentsCreate)) return "all"
	const rows = await repo.findAgentPermissionsForUsers([userId])
	return new Map(
		[...Map.groupBy(rows, (row) => row.agentId)].map(([agentId, grants]) => [
			agentId,
			effectiveAgentPermissions(grants.map((grant) => grant.permission)),
		]),
	)
}

export async function agentScope(userId: string, permission?: AgentPermission): Promise<Array<string> | "all"> {
	const access = await agentPermissionsById(userId)
	return access === "all"
		? "all"
		: [...access].filter(([, held]) => !permission || held.includes(permission)).map(([agentId]) => agentId)
}

export async function requireAgentScope(userId: string, permission: AgentPermission): Promise<Array<string> | "all"> {
	const scope = await agentScope(userId, permission)
	if (scope !== "all" && scope.length === 0) throw new PermissionDeniedError(`Missing ${permission}`)
	return scope
}

export async function requireAgentPermission(
	userId: string,
	agentId: string,
	permission: AgentPermission,
	notFoundCode: ProblemCode = PROBLEM_CODES.AGENT_NOT_FOUND,
): Promise<void> {
	const held = await listAgentPermissions(userId, agentId)
	if (held.length === 0) throw new ApiError(notFoundCode, HTTP_STATUS.NOT_FOUND)
	if (!held.includes(permission)) throw new PermissionDeniedError(`Missing ${permission}`)
}

async function requireScopedAuthority(
	actorId: string,
	grants: ReadonlyArray<{ agentId: string; permission: string }>,
): Promise<void> {
	if (!holdsScopedPermissions(await agentPermissionsById(actorId), grants))
		throw new PermissionExceedsOwnError("Cannot manage agent access beyond own permissions")
}

function holdsScopedPermissions(
	held: Map<string, Array<AgentPermission>> | "all",
	grants: ReadonlyArray<{ agentId: string; permission: string }>,
): boolean {
	return (
		held === "all" ||
		[...Map.groupBy(grants, (grant) => grant.agentId)].every(([agentId, targeted]) =>
			effectiveAgentPermissions(targeted.map((grant) => grant.permission)).every((permission) =>
				held.get(agentId)?.includes(permission),
			),
		)
	)
}

export async function listAgentGrantsOfRole(roleId: string): Promise<Array<{ agentId: string; permission: string }>> {
	await requireRole(roleId)
	return repo.findAgentPermissionsOfRoles([roleId])
}

export async function setRoleAgentAccess(
	actorId: string,
	roleId: string,
	agentId: string,
	permissions: Array<AgentPermission>,
): Promise<void> {
	assertUnique(permissions, "Agent permissions")
	if (permissions.some((permission) => !(AGENT_PERMISSIONS as ReadonlyArray<string>).includes(permission)))
		throw new InvalidRoleInputError("Unknown agent permission")
	await repo.withAccessLock(async () => {
		await managementPermissions(actorId, Permission.RolesManage)
		await requireAgentPermission(actorId, agentId, AgentPermission.AgentRead)
		await requireRole(roleId)
		if ((await permissionsOfRoles([roleId])).includes(Permission.AgentsCreate))
			throw new InvalidRoleInputError("Roles with agents:create already have access to every agent")
		const before = effectiveAgentPermissions(
			(await repo.findRoleAgentPermissions(roleId, agentId)).map(({ permission }) => permission),
		)
		const after = effectiveAgentPermissions(permissions)
		const changed = [
			...before.filter((permission) => !after.includes(permission)),
			...after.filter((permission) => !before.includes(permission)),
		]
		await requireScopedAuthority(
			actorId,
			changed.map((permission) => ({ agentId, permission })),
		)
		const normalized = permissions.filter(
			(permission) =>
				permission !== AgentPermission.AgentRead ||
				(!permissions.includes(AgentPermission.AgentManage) && !permissions.includes(AgentPermission.AgentDelete)),
		)
		try {
			await repo.replaceRoleAgentPermissions(roleId, agentId, normalized)
		} catch (error) {
			if (isForeignKeyViolation(error)) throw new ApiError(PROBLEM_CODES.AGENT_NOT_FOUND, HTTP_STATUS.NOT_FOUND)
			throw error
		}
	})
}

export const ROLE_NAME_MAX_LENGTH = 64
// Bounds a replacement request's database work; deployments may create more roles.
export const ROLE_IDS_MAX = 100

export class InvalidRoleInputError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.INVALID_REQUEST, HTTP_STATUS.BAD_REQUEST, message, undefined, options)
	}
}
export class RoleNotFoundError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.ROLE_NOT_FOUND, HTTP_STATUS.NOT_FOUND, message, undefined, options)
	}
}
export class DuplicateRoleNameError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.ROLE_NAME_TAKEN, HTTP_STATUS.CONFLICT, message, undefined, options)
	}
}
class DefaultRoleDeleteNotAllowedError extends ApiError {
	constructor() {
		super(
			PROBLEM_CODES.DEFAULT_ROLE_DELETE_NOT_ALLOWED,
			HTTP_STATUS.CONFLICT,
			"The preselected invitation role cannot be deleted",
		)
	}
}
class AgentManagerRoleDeleteNotAllowedError extends ApiError {
	constructor() {
		super(
			PROBLEM_CODES.AGENT_MANAGER_ROLE_DELETE_NOT_ALLOWED,
			HTTP_STATUS.CONFLICT,
			"The built-in Agent Manager role cannot be deleted",
		)
	}
}
class PermissionDeniedError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.PERMISSION_DENIED, HTTP_STATUS.FORBIDDEN, message, undefined, options)
	}
}
class PermissionExceedsOwnError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.PERMISSION_EXCEEDS_OWN, HTTP_STATUS.FORBIDDEN, message, undefined, options)
	}
}
class PasswordChangeRequiredError extends ApiError {
	constructor(message?: string, options?: ErrorOptions) {
		super(PROBLEM_CODES.PASSWORD_CHANGE_REQUIRED, HTTP_STATUS.FORBIDDEN, message, undefined, options)
	}
}

async function managementPermissions(actorId: string, permission: Permission): Promise<Array<Permission>> {
	const held = await listEffectivePermissions(actorId)
	if (!held.includes(permission)) throw new PermissionDeniedError(`Missing ${permission}`)
	if ((await identity.getUser(actorId)).mustChangePassword) {
		throw new PasswordChangeRequiredError("Password change required")
	}
	return held
}

function requireHeld(held: ReadonlyArray<Permission>, targeted: ReadonlyArray<Permission>): void {
	if (targeted.some((permission) => !held.includes(permission))) {
		throw new PermissionExceedsOwnError("Cannot manage access beyond own permissions")
	}
}

export type Role = { id: string; memberCount: number; name: string; permissions: Array<GrantablePermission> }
export type RoleInput = { name: string; permissions: Array<Permission> }
export type RoleSummary = { id: string; name: string }

function isGrantable(permission: string): permission is GrantablePermission {
	return (GRANTABLE_PERMISSIONS as ReadonlyArray<string>).includes(permission)
}

// Catalog order, so responses and comparisons never depend on insertion order.
function inCatalogOrder<P extends Permission>(permissions: Iterable<string>, catalog: ReadonlyArray<P>): Array<P> {
	const wanted = new Set(permissions)
	return catalog.filter((permission) => wanted.has(permission))
}

function assertUnique(values: Array<string>, label: string): void {
	if (new Set(values).size !== values.length) throw new InvalidRoleInputError(`${label} must not repeat`)
}

function normalizeRoleInput(input: RoleInput): { name: string; permissions: Array<GrantablePermission> } {
	const name = input.name.trim()
	if (name.length === 0) throw new InvalidRoleInputError("Role name is required")
	if (name.length > ROLE_NAME_MAX_LENGTH) {
		throw new InvalidRoleInputError(`Role name must be at most ${ROLE_NAME_MAX_LENGTH} characters`)
	}
	assertUnique(input.permissions, "Role permissions")
	const permissions = input.permissions.filter(isGrantable)
	if (permissions.length !== input.permissions.length) {
		throw new InvalidRoleInputError("Roles may hold only grantable permissions")
	}
	return {
		name,
		permissions: permissions.filter(
			(permission) => !permissions.some((other) => IMPLIED_BY[other]?.includes(permission)),
		),
	}
}

async function toRoles(rows: Array<repo.Role>): Promise<Array<Role>> {
	const ids = rows.map((row) => row.id)
	const [permissionRows, counts] = await Promise.all([repo.findPermissionsOfRoles(ids), repo.countMembersByRole(ids)])
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		permissions: inCatalogOrder(
			permissionRows.filter(({ roleId }) => roleId === row.id).map(({ permission }) => permission),
			GRANTABLE_PERMISSIONS,
		),
		memberCount: counts.find(({ roleId }) => roleId === row.id)?.memberCount ?? 0,
	}))
}

async function requireRole(id: string): Promise<repo.Role> {
	const row = await repo.findRoleById(id)
	if (!row) throw new RoleNotFoundError(`role ${id} not found`)
	return row
}

async function getRole(id: string): Promise<Role> {
	const row = await requireRole(id)
	const [permissions, counts] = await Promise.all([permissionsOfRoles([id]), repo.countMembersByRole([id])])
	return { id: row.id, name: row.name, permissions, memberCount: counts[0]?.memberCount ?? 0 }
}

export async function listRoles(): Promise<Array<Role>> {
	return toRoles(await repo.findRoles())
}

export async function manageableRoleIds(actorId: string, roles: ReadonlyArray<Role>): Promise<Array<string>> {
	const held = await listEffectivePermissions(actorId)
	const scoped = await agentPermissionsById(actorId)
	const grants = await repo.findAgentPermissionsOfRoles(roles.map((role) => role.id))
	return roles
		.filter(
			(role) =>
				role.permissions.every((permission) => held.includes(permission)) &&
				holdsScopedPermissions(
					scoped,
					grants.filter((grant) => grant.roleId === role.id),
				),
		)
		.map((role) => role.id)
}

export async function createRole(input: RoleInput, actorId: string): Promise<Role> {
	const value = normalizeRoleInput(input)
	return repo.withAccessLock(async () => {
		const held = await managementPermissions(actorId, Permission.RolesManage)
		requireHeld(held, value.permissions)
		const id = crypto.randomUUID()
		try {
			await repo.insertRoleWithPermissions({ id, name: value.name }, value.permissions)
		} catch (error) {
			if (isUniqueViolation(error)) throw new DuplicateRoleNameError("A role with this name already exists")
			throw error
		}
		return getRole(id)
	})
}

export async function updateRole(id: string, input: RoleInput, actorId: string): Promise<Role> {
	const value = normalizeRoleInput(input)
	return repo.withAccessLock(async () => {
		const held = await managementPermissions(actorId, Permission.RolesManage)
		const current = await getRole(id)
		requireHeld(held, [...current.permissions, ...value.permissions])
		try {
			await repo.updateRoleWithPermissions(id, value.name, value.permissions)
		} catch (error) {
			if (isUniqueViolation(error)) throw new DuplicateRoleNameError("A role with this name already exists")
			throw error
		}
		return getRole(id)
	})
}

export async function deleteRole(id: string, actorId: string): Promise<void> {
	await repo.withAccessLock(async () => {
		const held = await managementPermissions(actorId, Permission.RolesManage)
		const current = await getRole(id)
		requireHeld(held, current.permissions)
		if (id === DEFAULT_ROLE_ID) throw new DefaultRoleDeleteNotAllowedError()
		if (id === AGENT_MANAGER_ROLE_ID) throw new AgentManagerRoleDeleteNotAllowedError()
		await requireScopedAuthority(actorId, await repo.findAgentPermissionsOfRoles([id]))
		await repo.deleteRoleById(id)
	})
}

export async function assignRoles(
	userId: string,
	roleIds: Array<string>,
	actorId: string,
): Promise<Array<RoleSummary>> {
	assertUnique(roleIds, "Role ids")
	if (roleIds.length > ROLE_IDS_MAX) throw new InvalidRoleInputError(`At most ${ROLE_IDS_MAX} roles per user`)
	return repo.withAccessLock(async () => {
		const held = await managementPermissions(actorId, Permission.RolesManage)
		await identity.getUser(userId)
		if ((await repo.findRolesByIds(roleIds)).length !== roleIds.length) {
			throw new RoleNotFoundError(`assignRoles: unknown role for user ${userId}`)
		}
		const current = (await repo.findRolesOfUser(userId)).map(({ id }) => id)
		const changed = [...current.filter((id) => !roleIds.includes(id)), ...roleIds.filter((id) => !current.includes(id))]
		requireHeld(held, await permissionsOfRoles(changed))
		await requireScopedAuthority(actorId, await repo.findAgentPermissionsOfRoles(changed))
		try {
			await repo.replaceUserRoles(userId, roleIds)
		} catch (error) {
			if (!isForeignKeyViolation(error)) throw error
			await identity.getUser(userId)
			throw new RoleNotFoundError(`assignRoles: a role was deleted while assigning user ${userId}`)
		}
		return repo.findRolesOfUser(userId)
	})
}

export type UserWithAccess = Omit<PublicUser, "mustChangePassword"> & {
	permissions: Array<Permission>
	canManage: boolean
	mustChangePassword: boolean | null
	roles: Array<RoleSummary>
}

export async function listUsersWithAccess(actorId: string): Promise<Array<UserWithAccess>> {
	const users = await identity.listUsers()
	const userIds = users.map(({ id }) => id)
	const [roles, sources] = await Promise.all([
		repo.findRolesOfUsers(userIds),
		repo.findPermissionsForUsers([...new Set([...userIds, actorId])]),
	])
	const rolesByUser = Map.groupBy(roles, ({ userId }) => userId)
	const sourcesByUser = Map.groupBy(sources, ({ userId }) => userId)
	const held = effectivePermissions(sourcesByUser.get(actorId) ?? [])
	const scoped = await repo.findAgentPermissionsForUsers([...new Set([...userIds, actorId])])
	const ownScoped =
		held.includes(Permission.Admin) || held.includes(Permission.AgentsCreate)
			? "all"
			: new Map(
					[
						...Map.groupBy(
							scoped.filter((grant) => grant.userId === actorId),
							(grant) => grant.agentId,
						),
					].map(([agentId, grants]) => [agentId, effectiveAgentPermissions(grants.map((grant) => grant.permission))]),
				)
	const managesUsers = held.includes(Permission.UsersManage)
	return users.map((user) => {
		const permissions = effectivePermissions(sourcesByUser.get(user.id) ?? [])
		return {
			id: user.id,
			username: user.username,
			permissions,
			canManage:
				managesUsers &&
				permissions.every((permission) => held.includes(permission)) &&
				holdsScopedPermissions(
					ownScoped,
					scoped.filter((grant) => grant.userId === user.id),
				),
			mustChangePassword: managesUsers ? user.mustChangePassword : null,
			roles: (rolesByUser.get(user.id) ?? []).map(({ id, name }) => ({ id, name })),
		}
	})
}

export function listGrantablePermissions(): Array<{
	implies: Array<GrantablePermission>
	permission: GrantablePermission
}> {
	return GRANTABLE_PERMISSIONS.map((permission) => ({
		permission,
		implies: (IMPLIED_BY[permission] ?? []).filter(isGrantable),
	}))
}

async function permissionsOfRoles(roleIds: Array<string>): Promise<Array<GrantablePermission>> {
	const rows = await repo.findPermissionsOfRoles(roleIds)
	return inCatalogOrder(
		rows.map(({ permission }) => permission),
		GRANTABLE_PERMISSIONS,
	)
}

async function withManagedUser<T>(userId: string, actorId: string, action: () => Promise<T>): Promise<T> {
	return repo.withAccessLock(async () => {
		const held = await managementPermissions(actorId, Permission.UsersManage)
		await identity.getUser(userId)
		requireHeld(held, await listEffectivePermissions(userId))
		await requireScopedAuthority(actorId, await repo.findAgentPermissionsForUsers([userId]))
		return action()
	})
}

export async function resetUserPassword(userId: string, newPassword: string, actorId: string): Promise<void> {
	await withManagedUser(userId, actorId, () => identity.setPassword(userId, newPassword))
}

export async function deleteUser(userId: string, actorId: string): Promise<void> {
	await withManagedUser(userId, actorId, () => identity.deleteUser(userId))
}

export async function deleteCurrentUser(userId: string): Promise<void> {
	await repo.withAccessLock(async () => {
		if ((await listEffectivePermissions(userId)).includes(Permission.Admin)) {
			throw new AdminDeletionNotAllowedError()
		}
		await identity.deleteUser(userId)
	})
}
