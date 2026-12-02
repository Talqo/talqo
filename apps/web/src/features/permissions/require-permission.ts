import type { ListAgents200 } from "@/api/generated/models/agent/listAgents200.zod"
import type { GetMyPermissions200 } from "@/api/generated/models/roles/getMyPermissions200.zod"

import { useMatches } from "@tanstack/react-router"

export type Permission =
	GetMyPermissions200["permissions"][number] | ListAgents200["agents"][number]["permissions"][number]

export type AccessGate = "open" | "pending" | "error" | "denied"

type Requirement = { requires?: Permission | readonly Permission[] }

type PermissionQuery = {
	data?: { data: GetMyPermissions200 }
	isPending: boolean
	isError: boolean
}

// Carries the requirement into route context, for the layout to enforce.
export function requirePermission(permission: Permission, ...alternatives: Permission[]) {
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

// An unresolved request is never a denial.
export function accessGate(
	required: Permission | readonly Permission[] | undefined,
	query: PermissionQuery,
	agents?: { isPending: boolean; isError: boolean; data?: { data: ListAgents200 } },
): AccessGate {
	if (!required) return "open"
	if (query.isPending) return "pending"
	if (query.isError) return "error"
	const permissions: readonly string[] = query.data?.data.permissions ?? []
	const requirements: readonly Permission[] = typeof required === "string" ? [required] : required
	if (permissions.includes("admin") || requirements.some((permission) => permissions.includes(permission)))
		return "open"
	if (
		requirements.some(
			(permission) =>
				permission.startsWith("agents:") || permission === "stats:read" || permission === "conversations:read",
		)
	) {
		if (!agents || agents.isPending) return "pending"
		if (agents.isError) return "error"
		return agents.data?.data.agents.some((agent) =>
			requirements.some((permission) => (agent.permissions as readonly string[]).includes(permission)),
		)
			? "open"
			: "denied"
	}
	return "denied"
}
