import type { Role } from "@/api/generated/models/role.zod"
import type { ReactNode } from "react"

import { useGetSession } from "@/api/generated/identity/identity"
import {
	useGetMyPermissions,
	useListGrantablePermissions,
	useListRoles,
	useListUsers,
} from "@/api/generated/roles/roles"
import { PageHeader } from "@/components/page-header"
import { PageSkeleton } from "@/components/page-skeleton"
import { ProblemAlert } from "@/components/problem-alert"
import { AccessDenied } from "@/features/permissions/components/access-denied"
import { useAccessError } from "@/features/permissions/use-access-error"
import { useDirtyFormGuard } from "@/lib/use-dirty-form-guard"
import { buttonVariants } from "@talqo/ui/components/button"
import { Link } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { RoleAccessCard } from "./role-access-card"
import { RoleDangerZone } from "./role-danger-zone"
import { holdsAll, type PermissionCatalog } from "./role-form"
import { UpdateRoleForm } from "./update-role-form"

type RoleQueryState = {
	error: unknown
	isError: boolean
	isPending: boolean
	refetch: () => unknown
}

function RoleLoading() {
	const { t } = useTranslation()
	return (
		<>
			<output className="sr-only">{t("roles.loading")}</output>
			<PageSkeleton />
		</>
	)
}

function FailedRoleQuery({ failed, queries }: { failed: RoleQueryState; queries: ReadonlyArray<RoleQueryState> }) {
	return (
		<ProblemAlert
			error={failed.error}
			onRetry={() => {
				for (const query of queries) if (query.isError) void query.refetch()
			}}
		/>
	)
}

type RolePageData = {
	catalog: PermissionCatalog | undefined
	changeable: boolean | undefined
	forbidden: boolean
	held: ReadonlyArray<string> | undefined
	ownRoles: ReadonlyArray<Role>
	role: Role | undefined
	roles: ReadonlyArray<Role> | undefined
}

type RolePageCallbacks = {
	onAccessDirtyChange: (dirty: boolean) => void
	onRoleDirtyChange: (dirty: boolean) => void
	onRoleSavingChange: (saving: boolean) => void
}

function RoleContent({
	callbacks,
	data,
	queries,
	saving,
}: {
	callbacks: RolePageCallbacks
	data: RolePageData
	queries: ReadonlyArray<RoleQueryState>
	saving: boolean
}): ReactNode {
	const { t } = useTranslation()
	const { catalog, changeable, forbidden, held, ownRoles, role, roles } = data
	if (forbidden) return <AccessDenied />
	if (queries.some(({ isPending }) => isPending)) return <RoleLoading />
	const failed = queries.find(({ isError }) => isError)
	if (failed) return <FailedRoleQuery failed={failed} queries={queries} />
	if (!roles || !catalog || !held) throw new Error("Role queries settled without required data")
	if (!role)
		return (
			<p role="alert" className="text-muted-foreground">
				{t("problems.role-not-found")}
			</p>
		)
	return (
		<>
			<PageHeader title={role.name} description={t("roles.settingsDescription")} />
			{!changeable ? <p className="text-muted-foreground text-sm">{t("roles.cannotChange")}</p> : null}
			<UpdateRoleForm
				role={role}
				catalog={catalog}
				heldPermissions={held}
				ownRoles={ownRoles}
				disabled={!changeable}
				onDirtyChange={callbacks.onRoleDirtyChange}
				onSavingChange={callbacks.onRoleSavingChange}
			/>
			{role.permissions.includes("agents:manage_all") ? null : (
				<RoleAccessCard roleId={role.id} onDirtyChange={callbacks.onAccessDirtyChange} />
			)}
			{changeable ? <RoleDangerZone role={role} heldPermissions={held} ownRoles={ownRoles} disabled={saving} /> : null}
		</>
	)
}

export function RolePage({ roleId }: { roleId: string }) {
	const { t } = useTranslation()
	const [roleDirty, setRoleDirty] = useState(false)
	const [roleSaving, setRoleSaving] = useState(false)
	const [accessDirty, setAccessDirty] = useState(false)
	const dirty = roleDirty || accessDirty
	const dirtyGuard = useDirtyFormGuard(dirty)
	const rolesQuery = useListRoles()
	const catalogQuery = useListGrantablePermissions()
	const heldQuery = useGetMyPermissions()
	const usersQuery = useListUsers()
	const sessionQuery = useGetSession()
	const queries = [rolesQuery, catalogQuery, heldQuery, usersQuery, sessionQuery]
	const forbidden = useAccessError(...queries.map(({ error }) => error))
	const roles = rolesQuery.data?.data.roles
	const role = roles?.find(({ id }) => id === roleId)
	const catalog = catalogQuery.data?.data.permissions
	const held = heldQuery.data?.data.permissions
	const ownRoleIds = new Set(
		usersQuery.data?.data.users.find(({ id }) => id === sessionQuery.data?.data.user?.id)?.roles.map(({ id }) => id) ??
			[],
	)
	const ownRoles = roles?.filter(({ id }) => ownRoleIds.has(id)) ?? []
	const changeable =
		role && held && holdsAll(held, role.permissions) && rolesQuery.data?.data.manageableRoleIds.includes(role.id)

	return (
		<div className="space-y-6">
			<Link to="/dashboard/team/roles" className={buttonVariants({ variant: "ghost", className: "-ml-2" })}>
				<ArrowLeft className="size-4" />
				{t("roles.back")}
			</Link>
			<RoleContent
				callbacks={{
					onAccessDirtyChange: setAccessDirty,
					onRoleDirtyChange: setRoleDirty,
					onRoleSavingChange: setRoleSaving,
				}}
				data={{ catalog, changeable, forbidden, held, ownRoles, role, roles }}
				queries={queries}
				saving={roleSaving}
			/>
			{dirtyGuard}
		</div>
	)
}
