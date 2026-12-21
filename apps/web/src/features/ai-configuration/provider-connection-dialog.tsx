import {
	getGetAiProviderConfigurationQueryKey,
	getListAiProviderConnectionsQueryKey,
	listAiProviderConnections,
	useCreateAiProviderConnection,
	useUpdateAiProviderConnection,
} from "@/api/generated/ai-providers/ai-providers.ts"
import { getProblemMessage } from "@/lib/problem-message.ts"
import { Button } from "@talqo/ui/components/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@talqo/ui/components/dialog"
import { Input } from "@talqo/ui/components/input"
import { Label } from "@talqo/ui/components/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@talqo/ui/components/select"
import { useQueryClient } from "@tanstack/react-query"
import { Lock, Pencil, Plus } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import type { ConnectionDraft } from "./provider-connection-form.ts"
import type { ProviderConnection, ProviderMetadata } from "./types.ts"

import { ProviderBrand, providerLabelKeys } from "./provider-brand"
import { useConnectionDraft } from "./provider-connection-form.ts"

const CONFLICT_STATUS = 409
const fieldLabels: Record<string, string> = {
	apiKey: "aiConfiguration.fields.apiKey",
	accessKeyId: "aiConfiguration.fields.accessKeyId",
	secretAccessKey: "aiConfiguration.fields.secretAccessKey",
	sessionToken: "aiConfiguration.fields.sessionToken",
	baseURL: "aiConfiguration.fields.baseURL",
	project: "aiConfiguration.fields.project",
	apiVersion: "aiConfiguration.fields.apiVersion",
	region: "aiConfiguration.fields.region",
}

export function ProviderConnectionDialog({
	connection,
	providers,
	embeddingConnectionId,
}: {
	connection?: ProviderConnection
	providers: Array<ProviderMetadata>
	embeddingConnectionId?: string
}) {
	const { t } = useTranslation()
	const [open, setOpen] = useState(false)
	const [pending, setPending] = useState(false)
	// A provider this build does not know cannot be edited; omit the trigger instead of opening an empty dialog.
	if (connection && !providers.some(({ id }) => id === connection.providerId)) return null
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!pending) setOpen(next)
			}}
		>
			<DialogTrigger
				render={
					<Button
						variant={connection ? "ghost" : "default"}
						size={connection ? "icon-sm" : "default"}
						aria-label={connection ? t("aiConfiguration.editProviderNamed", { name: connection.name }) : undefined}
					/>
				}
			>
				{connection ? (
					<Pencil className="size-4" />
				) : (
					<>
						<Plus className="size-4" />
						{t("aiConfiguration.addProvider")}
					</>
				)}
			</DialogTrigger>
			{open && (
				<ConnectionEditor
					connection={connection}
					providers={providers}
					embeddingConnectionId={embeddingConnectionId}
					close={() => setOpen(false)}
					onPending={setPending}
					busy={pending}
				/>
			)}
		</Dialog>
	)
}

function ConnectionEditor({
	connection: initialConnection,
	providers,
	embeddingConnectionId,
	close,
	onPending,
	busy,
}: {
	connection?: ProviderConnection
	providers: Array<ProviderMetadata>
	embeddingConnectionId?: string
	close: () => void
	onPending: (pending: boolean) => void
	busy: boolean
}) {
	const { t } = useTranslation()
	const client = useQueryClient()
	const form = useConnectionDraft(initialConnection)
	const { connection, confirmed } = form
	const [error, setError] = useState<unknown>(null)
	const create = useCreateAiProviderConnection()
	const update = useUpdateAiProviderConnection()
	const pending = create.isPending || update.isPending || busy
	const provider = providers.find(({ id }) => id === form.draft.providerId)
	if (!provider)
		return (
			<DialogContent closeLabel={t("common.close")} showCloseButton>
				<DialogHeader>
					<DialogTitle>{connection ? t("aiConfiguration.editProvider") : t("aiConfiguration.addProvider")}</DialogTitle>
					<DialogDescription>{t("aiConfiguration.connectionUnavailable")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={close}>
						{t("common.cancel")}
					</Button>
				</DialogFooter>
			</DialogContent>
		)
	const reindex = connection?.id === embeddingConnectionId && form.changedSettings

	async function submit() {
		if (pending) return
		setError(null)
		onPending(true)
		try {
			if (connection)
				await update.mutateAsync({
					connectionId: connection.id,
					data: { ...form.input, expectedRevision: connection.revision },
				})
			else await create.mutateAsync({ data: form.input })
			await Promise.all([
				client.invalidateQueries({ queryKey: getListAiProviderConnectionsQueryKey() }),
				client.invalidateQueries({ queryKey: getGetAiProviderConfigurationQueryKey() }),
			])
			close()
		} catch (caught) {
			setError(caught)
		} finally {
			onPending(false)
		}
	}

	async function reload() {
		onPending(true)
		try {
			const response = await client.fetchQuery({
				queryKey: getListAiProviderConnectionsQueryKey(),
				queryFn: ({ signal }) => listAiProviderConnections({ signal }),
				staleTime: 0,
			})
			const latest = response.data.connections.find(({ id }) => id === connection?.id)
			if (!latest) {
				close()
				return
			}
			form.reload(latest)
			setError(null)
			update.reset()
		} catch (caught) {
			setError(caught)
		} finally {
			onPending(false)
		}
	}

	return (
		<DialogContent closeLabel={t("common.close")} showCloseButton={!pending}>
			<DialogHeader>
				<DialogTitle>{connection ? t("aiConfiguration.editProvider") : t("aiConfiguration.addProvider")}</DialogTitle>
				<DialogDescription>{t("aiConfiguration.providerDialogDescription")}</DialogDescription>
			</DialogHeader>
			<form
				className="space-y-4"
				onSubmit={(event) => {
					event.preventDefault()
					void submit()
				}}
			>
				<fieldset disabled={pending} className="space-y-4">
					<ConnectionFields form={form} provider={provider} providers={providers} />
					{reindex && (
						<label className="flex items-start gap-2 text-sm">
							<input
								type="checkbox"
								checked={confirmed}
								required
								onChange={(event) => form.setConfirmed(event.target.checked)}
							/>
							{t("aiConfiguration.reembedWarning")}
						</label>
					)}
				</fieldset>
				<ConnectionSaveError
					error={error}
					conflict={update.error?.status === CONFLICT_STATUS}
					pending={pending}
					reload={reload}
				/>
				<ConnectionActions pending={pending} needsConfirmation={reindex && !confirmed} close={close} />
			</form>
		</DialogContent>
	)
}

function ConnectionActions({
	pending,
	needsConfirmation,
	close,
}: {
	pending: boolean
	needsConfirmation: boolean
	close: () => void
}) {
	const { t } = useTranslation()
	return (
		<DialogFooter>
			<Button type="button" variant="outline" disabled={pending} onClick={close}>
				{t("common.cancel")}
			</Button>
			<Button type="submit" disabled={pending || needsConfirmation}>
				{pending ? t("aiConfiguration.saving") : t("aiConfiguration.save")}
			</Button>
		</DialogFooter>
	)
}

function ConnectionSaveError({
	error,
	conflict,
	pending,
	reload,
}: {
	error: unknown
	conflict: boolean
	pending: boolean
	reload: () => Promise<void>
}) {
	const { t } = useTranslation()
	return (
		<>
			{error !== null && (
				<p role="alert" className="text-destructive text-sm">
					{getProblemMessage(error, t, t("aiConfiguration.saveFailed"))}
				</p>
			)}
			{conflict && (
				<div className="space-y-2">
					<p className="text-sm">{t("aiConfiguration.revisionConflict")}</p>
					<Button type="button" variant="outline" disabled={pending} onClick={() => void reload()}>
						{t("aiConfiguration.reloadSettings")}
					</Button>
				</div>
			)}
		</>
	)
}

function ConnectionFields({
	form,
	provider,
	providers,
}: {
	form: ConnectionDraft
	provider: ProviderMetadata
	providers: Array<ProviderMetadata>
}) {
	const { t } = useTranslation()
	const { draft, setDraft } = form
	return (
		<>
			<div className="space-y-2">
				<Label htmlFor="connection-name">{t("aiConfiguration.connectionName")}</Label>
				<Input
					id="connection-name"
					value={draft.name}
					maxLength={100}
					required
					onChange={(event) => setDraft((previous) => ({ ...previous, name: event.target.value }))}
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="connection-provider">{t("aiConfiguration.fields.provider")}</Label>
				<Select
					value={draft.providerId}
					disabled={!!form.connection}
					onValueChange={(id) => {
						if (id)
							setDraft((previous) => ({
								...previous,
								providerId: id,
								settings: {},
								credentials: {},
								authMode: "static",
							}))
					}}
				>
					<SelectTrigger id="connection-provider" className="w-full">
						<SelectValue>
							{(id: ProviderMetadata["id"]) => (
								<span className="flex items-center gap-2">
									<ProviderBrand providerId={id} />
									{t(providerLabelKeys[id])}
								</span>
							)}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{providers.map((item) => (
							<SelectItem key={item.id} value={item.id}>
								<span className="flex items-center gap-2">
									<ProviderBrand providerId={item.id} />
									{t(providerLabelKeys[item.id])}
								</span>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<AuthenticationModeField form={form} provider={provider} />
			{provider.settingFields.map((field) => (
				<div key={field} className="space-y-2">
					<Label htmlFor={`connection-${field}`}>{t(fieldLabels[field] ?? field)}</Label>
					<Input
						id={`connection-${field}`}
						value={draft.settings[field] ?? ""}
						required={provider.requiredSettingFields.includes(field)}
						onChange={(event) => {
							setDraft((previous) => ({
								...previous,
								settings: { ...previous.settings, [field]: event.target.value },
							}))
							form.setConfirmed(false)
						}}
					/>
				</div>
			))}
			<CredentialFields form={form} provider={provider} />
			<div className="space-y-2">
				<Label htmlFor="connection-limit">{t("aiConfiguration.requestLimit")}</Label>
				<Input
					id="connection-limit"
					type="number"
					min={0}
					max={2_147_483_647}
					step={1}
					required
					value={draft.limit}
					onChange={(event) => setDraft((previous) => ({ ...previous, limit: event.target.value }))}
				/>
				<p className="text-muted-foreground text-xs">{t("aiConfiguration.requestLimitHelp")}</p>
			</div>
		</>
	)
}

function AuthenticationModeField({ form, provider }: { form: ConnectionDraft; provider: ProviderMetadata }) {
	const { t } = useTranslation()
	const { draft, setDraft } = form
	if (provider.authModes.length <= 1) return null
	return (
		<div className="space-y-2">
			<Label htmlFor="connection-auth">{t("aiConfiguration.fields.authentication")}</Label>
			<Select
				value={draft.authMode}
				onValueChange={(mode) => {
					if (mode) setDraft((previous) => ({ ...previous, authMode: mode, credentials: {} }))
				}}
			>
				<SelectTrigger id="connection-auth" className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{provider.authModes.map((mode) => (
						<SelectItem key={mode} value={mode}>
							{mode === "static" ? t("aiConfiguration.auth.static") : t("aiConfiguration.auth.deploymentIdentity")}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	)
}

function CredentialFields({ form, provider }: { form: ConnectionDraft; provider: ProviderMetadata }) {
	const { t } = useTranslation()
	const { draft, setDraft } = form
	const required = form.replaceRequired || form.replaceRequested || form.replacing
	if (draft.authMode !== "static") return null
	const saved = !form.credentialsEditable
	return (
		<>
			{form.replaceRequired && form.connection?.hasCredentials && (
				<p className="text-muted-foreground text-xs">{t("aiConfiguration.replaceRequired")}</p>
			)}
			{saved ? (
				<div className="space-y-2">
					<div className="space-y-1">
						{provider.credentialFields.map((field) => (
							<Label key={field}>{t(fieldLabels[field] ?? field)}</Label>
						))}
					</div>
					<div className="h-control rounded-control px-control-padding flex items-center justify-between gap-3 border">
						<span className="text-muted-foreground flex items-center gap-2 text-sm">
							<Lock aria-hidden className="size-4" />
							{t("aiConfiguration.savedCredentials")}
						</span>
						<Button type="button" variant="ghost" size="sm" onClick={form.requestReplace}>
							<Pencil aria-hidden className="size-4" />
							{t("aiConfiguration.replaceCredentials")}
						</Button>
					</div>
				</div>
			) : (
				provider.credentialFields.map((field) => (
					<div key={field} className="space-y-2">
						<Label htmlFor={`connection-${field}`}>{t(fieldLabels[field] ?? field)}</Label>
						<Input
							id={`connection-${field}`}
							type="password"
							autoComplete="new-password"
							value={draft.credentials[field] ?? ""}
							required={required && provider.requiredCredentialFields.includes(field)}
							onChange={(event) =>
								setDraft((previous) => ({
									...previous,
									credentials: { ...previous.credentials, [field]: event.target.value },
								}))
							}
						/>
					</div>
				))
			)}
		</>
	)
}
