import type { ListAgents200 } from "@/api/generated/models/agent/listAgents200.zod"
import type { GetMyPermissions200 } from "@/api/generated/models/roles/getMyPermissions200.zod"

import { useMatches } from "@tanstack/react-router"

export type Permission =
	GetMyPermissions200["permissions"][number] | ListAgents200["agents"][number]["permissions"][number]

export type AccessGate = "open" | "pending" | "error" | "denied"

type Requirement = { requires?: Permission | ReadonlyArray<Permission> }

type PermissionQuery = {
	data?: { data: GetMyPermissions200 }
	isPending: boolean
	isError: boolean
}

// Carries the requirement into route context, for the layout to enforce.
export function requirePermission(permission: Permission, ...alternatives: Array<Permission>) {
	return () => ({ requires: alternatives.length > 0 ? [permission, ...alternatives] : permission }) as const
}

// Matches arrive root-first, so the last requirement found is the deepest.
export function useRequiredPermission(): Requirement["requires"] {
	let required: Requirement["requires"]
	for (const match of useMatches()) {
		required = (match.context as Requirement).requires ?? required
	}
	return required
}

type AgentsQuery = { isPending: boolean; isError: boolean; data?: { data: ListAgents200 } }

function isAgentScoped(required: Permission): boolean {
	return required.startsWith("agents:") || required === "stats:read" || required === "conversations:read"
}

function agentAccessGate(requirements: ReadonlyArray<Permission>, agents: AgentsQuery | undefined): AccessGate {
	if (!agents || agents.isPending) return "pending"
	if (agents.isError) return "error"
	return agents.data?.data.agents.some((agent) =>
		requirements.some((permission) => (agent.permissions as ReadonlyArray<string>).includes(permission)),
	)
		? "open"
		: "denied"
}

function permissionState(query: PermissionQuery): "pending" | "error" | undefined {
	if (query.isPending) return "pending"
	if (query.isError) return "error"
	return undefined
}

function hasPermission(query: PermissionQuery, requirements: ReadonlyArray<Permission>): boolean {
	const permissions: ReadonlyArray<string> = query.data?.data.permissions ?? []
	return permissions.includes("admin") || requirements.some((required) => permissions.includes(required))
}

// An unresolved request is never a denial.
export function accessGate(
	required: Permission | ReadonlyArray<Permission> | undefined,
	query: PermissionQuery,
	agents?: AgentsQuery,
): AccessGate {
	if (!required) return "open"
	const state = permissionState(query)
	if (state) return state
	const requirements: ReadonlyArray<Permission> = typeof required === "string" ? [required] : required
	if (hasPermission(query, requirements)) return "open"
	return requirements.some(isAgentScoped) ? agentAccessGate(requirements, agents) : "denied"
}
