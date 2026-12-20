import {
	getListAiProviderConnectionsQueryKey,
	useDeleteAiProviderConnection,
	useGetAiProviderConfiguration,
	useListAiProviderConnections,
	useListAiProviders,
} from "@/api/generated/ai-providers/ai-providers.ts"
import { PageHeader } from "@/components/page-header"
import { PageSkeleton } from "@/components/page-skeleton"
import { ProblemAlert } from "@/components/problem-alert"
import { useDirtyFormGuard } from "@/lib/use-dirty-form-guard"
import { Badge } from "@talqo/ui/components/badge"
import { Button } from "@talqo/ui/components/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@talqo/ui/components/card"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@talqo/ui/components/dialog"
import { EmptyState } from "@talqo/ui/components/empty-state"
import { useQueryClient } from "@tanstack/react-query"
import { CircleCheckIcon, CircleXIcon, Layers, Link2, MessageSquareText, Plug, ScanText, Trash2 } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import type { AiProviderConfiguration, ProviderConnection, ProviderMetadata } from "./types.ts"

import { testSignature } from "./ai-configuration-form"
import { useModelDraft } from "./model-configuration-form"
import { ModelSelectionFields } from "./model-selection-fields"
import { ProviderBrand, providerLabelKeys } from "./provider-brand"
import { ProviderConnectionDialog } from "./provider-connection-dialog"
import { type TestResult, useConfigurationTest } from "./test-configuration"

function RemoveConnection({
	connection,
	configuration,
}: {
	connection: ProviderConnection
	configuration: AiProviderConfiguration
}) {
	const { t } = useTranslation()
	const client = useQueryClient()
	const remove = useDeleteAiProviderConnection()
	const [open, setOpen] = useState(false)
	const referenced = (["text", "embedding", "smallText"] as const).filter(
		(role) => configuration[role]?.connectionId === connection.id,
	)
	const labels = {
		text: t("aiConfiguration.textTitle"),
		embedding: t("aiConfiguration.embeddingTitle"),
		smallText: t("aiConfiguration.smallTextTitle"),
	}
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!remove.isPending) setOpen(next)
			}}
		>
			<DialogTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t("aiConfiguration.removeProviderNamed", { name: connection.name })}
					/>
				}
			>
				<Trash2 className="size-4" />
			</DialogTrigger>
			<DialogContent closeLabel={t("common.close")}>
				<DialogHeader>
					<DialogTitle>{t("aiConfiguration.removeProvider")}</DialogTitle>
					<DialogDescription>
						{referenced.length
							? t("aiConfiguration.providerInUse", { selections: referenced.map((role) => labels[role]).join(", ") })
							: t("aiConfiguration.removeProviderHelp", { name: connection.name })}
					</DialogDescription>
				</DialogHeader>
				{remove.isError && <ProblemAlert error={remove.error} fallback={t("aiConfiguration.saveFailed")} />}
				<DialogFooter>
					<Button variant="outline" disabled={remove.isPending} onClick={() => setOpen(false)}>
						{t("common.cancel")}
					</Button>
					{!referenced.length && (
						<Button
							variant="destructive"
							disabled={remove.isPending}
							onClick={() => {
								void remove
									.mutateAsync({ connectionId: connection.id, data: { expectedRevision: connection.revision } })
									.then(async () => {
										await client.invalidateQueries({ queryKey: getListAiProviderConnectionsQueryKey() })
										setOpen(false)
									})
									.catch(() => undefined)
							}}
						>
							{t("aiConfiguration.removeProvider")}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

function ModelsEditor({
	configuration,
	connections,
	providers,
}: {
	configuration: AiProviderConfiguration
	connections: Array<ProviderConnection>
	providers: Array<ProviderMetadata>
}) {
	const { t } = useTranslation()
	const form = useModelDraft(configuration, connections)
	const { draft, setDraft, confirming, setConfirming, save, dirty, reloading, reloadError } = form
	const testing = useConfigurationTest(draft, connections)
	const guard = useDirtyFormGuard(dirty)
	const latestSignature = useRef(testSignature(draft, connections))
	useEffect(() => {
		latestSignature.current = testSignature(draft, connections)
	}, [draft, connections])
	const statusOf = (role: TestResult["role"]) => testing.results?.find((result) => result.role === role)?.outcome
	const roleSections = [
		{
			role: "text",
			title: t("aiConfiguration.textTitle"),
			description: t("aiConfiguration.textDescription"),
			icon: MessageSquareText,
		},
		{
			role: "embedding",
			title: t("aiConfiguration.embeddingTitle"),
			description: t("aiConfiguration.embeddingDescription"),
			icon: Layers,
		},
	] as const

	async function testAndSave() {
		if (!form.ready || testing.testing || save.isPending || reloading) return
		const test = await testing.test()
		if (test?.signature !== latestSignature.current) return
		const tested = (["text", "embedding", "smallText"] as const).filter((role) => draft[role])
		const passed = tested.every((role) =>
			test.results.some((result) => result.role === role && result.outcome === "success"),
		)
		if (passed) form.submit()
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle level={2}>{t("aiConfiguration.modelsTitle")}</CardTitle>
				<CardDescription>{t("aiConfiguration.modelsDescription")}</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					className="space-y-6"
					onSubmit={(event) => {
						event.preventDefault()
						void testAndSave()
					}}
				>
					{roleSections.map(({ role, ...section }) => (
						<section key={role} className="space-y-4">
							<ModelIntro {...section} status={statusOf(role)} />
							<ModelSelectionFields
								modelRole={role}
								value={draft[role]}
								providers={providers}
								connections={connections}
								disabled={save.isPending}
								onChange={(selection) => setDraft((previous) => ({ ...previous, [role]: selection }))}
							/>
						</section>
					))}
					<SmallTextSelection
						form={form}
						providers={providers}
						connections={connections}
						status={statusOf("smallText")}
					/>
					{save.isError && <ProblemAlert error={save.error} fallback={t("aiConfiguration.saveFailed")} />}
					{form.conflict && (
						<div role="alert" className="space-y-2">
							<p>{t("aiConfiguration.revisionConflict")}</p>
							<Button type="button" variant="outline" disabled={reloading} onClick={() => void form.reload()}>
								{t("aiConfiguration.reloadSettings")}
							</Button>
						</div>
					)}
					{reloadError !== null && <ProblemAlert error={reloadError} fallback={t("aiConfiguration.loadError")} />}
					<TestAnnouncement results={testing.results} />
					<ModelActions form={form} testing={testing} />
					{guard}
				</form>
				<Dialog
					open={confirming}
					onOpenChange={(open) => {
						if (!save.isPending) setConfirming(open)
					}}
				>
					<DialogContent closeLabel={t("common.close")}>
						<DialogHeader>
							<DialogTitle>{t("aiConfiguration.reembedTitle")}</DialogTitle>
							<DialogDescription>{t("aiConfiguration.reembedWarning")}</DialogDescription>
						</DialogHeader>
						{save.isError && <ProblemAlert error={save.error} fallback={t("aiConfiguration.saveFailed")} />}
						<DialogFooter>
							<Button variant="outline" disabled={save.isPending} onClick={() => setConfirming(false)}>
								{t("common.cancel")}
							</Button>
							<Button disabled={save.isPending} onClick={() => form.commit()}>
								{t("aiConfiguration.reembedConfirm")}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</CardContent>
		</Card>
	)
}

function ModelActions({
	form,
	testing,
}: {
	form: ReturnType<typeof useModelDraft>
	testing: ReturnType<typeof useConfigurationTest>
}) {
	const { t } = useTranslation()
	const { ready, dirty, save, reloading } = form
	return (
		<div className="flex flex-wrap justify-end gap-2">
			{testing.testing && (
				<Button type="button" variant="outline" onClick={testing.cancel}>
					{t("common.cancel")}
				</Button>
			)}
			<Button
				type="button"
				variant="outline"
				disabled={!ready || testing.testing || save.isPending}
				onClick={() => void testing.test()}
			>
				{testing.testing ? t("aiConfiguration.testing") : t("aiConfiguration.testConfiguration")}
			</Button>
			{save.isSuccess && !dirty && (
				<output className="text-muted-foreground self-center text-sm">{t("aiConfiguration.saved")}</output>
			)}
			<Button type="submit" disabled={!ready || !dirty || testing.testing || save.isPending || reloading}>
				{save.isPending ? t("aiConfiguration.saving") : t("aiConfiguration.testAndSave")}
			</Button>
		</div>
	)
}

function ModelIntro({
	icon: Icon,
	title,
	description,
	action,
	status,
}: {
	icon: typeof MessageSquareText
	title: string
	description: string
	action?: ReactNode
	status?: TestResult["outcome"]
}) {
	const { t } = useTranslation()
	return (
		<div className="flex items-start justify-between gap-4">
			<div className="flex items-start gap-3">
				{status === undefined ? (
					<Icon aria-hidden className="text-muted-foreground mt-0.5 size-4" />
				) : (
					<>
						{status === "success" ? (
							<CircleCheckIcon aria-hidden className="text-success mt-0.5 size-4" />
						) : (
							<CircleXIcon aria-hidden className="text-destructive mt-0.5 size-4" />
						)}
						<span className="sr-only">
							{status === "success" ? t("aiConfiguration.testSuccess") : t("aiConfiguration.testFailed")}
						</span>
					</>
				)}
				<div className="space-y-1">
					<h3 className="font-medium">{title}</h3>
					<p className="text-muted-foreground text-sm">{description}</p>
				</div>
			</div>
			{action}
		</div>
	)
}

function SmallTextSelection({
	form,
	providers,
	connections,
	status,
}: {
	form: ReturnType<typeof useModelDraft>
	providers: Array<ProviderMetadata>
	connections: Array<ProviderConnection>
	status?: TestResult["outcome"]
}) {
	const { t } = useTranslation()
	const { draft, setDraft, save } = form
	const inherited = draft.smallText === null
	const textConnection = connections.find(({ id }) => id === draft.text.connectionId)
	return (
		<section className="space-y-4">
			<ModelIntro
				icon={ScanText}
				title={t("aiConfiguration.smallTextTitle")}
				description={t("aiConfiguration.smallTextDescription")}
				status={status}
				action={
					inherited ? (
						<Badge variant="secondary">
							<Link2 aria-hidden />
							{t("aiConfiguration.sameAsText")}
						</Badge>
					) : (
						<Button
							type="button"
							variant="link"
							size="sm"
							disabled={save.isPending}
							onClick={() => setDraft((previous) => ({ ...previous, smallText: null }))}
						>
							{t("aiConfiguration.useTextModel")}
						</Button>
					)
				}
			/>
			{draft.smallText === null ? (
				<div className="flex flex-wrap items-center justify-between gap-3 pl-7">
					<p className="text-muted-foreground text-sm">
						{textConnection?.name ?? t("aiConfiguration.chooseProvider")} ·{" "}
						{draft.text.modelId || t("aiConfiguration.noModelSelected")} ·{" "}
						{draft.text.reasoningEffort ?? t("aiConfiguration.providerDefault")}
					</p>
					<Button
						type="button"
						variant="link"
						size="sm"
						disabled={save.isPending}
						onClick={() =>
							setDraft((previous) => ({
								...previous,
								smallText: { ...previous.text, modelId: "", reasoningEffort: null },
							}))
						}
					>
						{t("aiConfiguration.chooseDifferentModel")}
					</Button>
				</div>
			) : (
				<ModelSelectionFields
					modelRole="smallText"
					value={draft.smallText}
					providers={providers}
					connections={connections}
					disabled={save.isPending}
					onChange={(smallText) => setDraft((previous) => ({ ...previous, smallText }))}
				/>
			)}
		</section>
	)
}

function TestAnnouncement({ results }: { results: Array<TestResult> | null }) {
	const { t } = useTranslation()
	const roles = {
		text: t("aiConfiguration.textTitle"),
		embedding: t("aiConfiguration.embeddingTitle"),
		smallText: t("aiConfiguration.smallTextTitle"),
	}
	return (
		<p aria-live="polite" aria-atomic="true" className="sr-only">
			{(results ?? [])
				.map(
					({ role, outcome }) =>
						`${roles[role]}: ${outcome === "success" ? t("aiConfiguration.testSuccess") : t("aiConfiguration.testFailed")}`,
				)
				.join(". ")}
		</p>
	)
}

export function AiConfigurationPage() {
	const { t } = useTranslation()
	const providers = useListAiProviders()
	const configuration = useGetAiProviderConfiguration()
	const connections = useListAiProviderConnections()
	if (providers.isLoading || configuration.isLoading || connections.isLoading) return <PageSkeleton />
	if (!providers.data || !configuration.data || !connections.data)
		return (
			<ProblemAlert
				error={providers.error ?? configuration.error ?? connections.error}
				fallback={t("aiConfiguration.loadError")}
				onRetry={() => {
					void providers.refetch()
					void configuration.refetch()
					void connections.refetch()
				}}
			/>
		)
	const metadata = providers.data.data.providers
	const saved = configuration.data.data
	return (
		<div className="space-y-6">
			<PageHeader title={t("aiConfiguration.heading")} description={t("aiConfiguration.subheading")} />
			{saved.health === "unusable" && (
				<p role="alert" className="text-destructive text-sm">
					{t("aiConfiguration.credentialsRequired")}
				</p>
			)}
			<Card>
				<CardHeader>
					<CardTitle level={2}>{t("aiConfiguration.providersTitle")}</CardTitle>
					<CardDescription>{t("aiConfiguration.providersDescription")}</CardDescription>
					<CardAction>
						<ProviderConnectionDialog providers={metadata} />
					</CardAction>
				</CardHeader>
				<CardContent>
					{connections.data.data.connections.length === 0 ? (
						<EmptyState
							icon={Plug}
							title={t("aiConfiguration.noProviders")}
							description={t("aiConfiguration.providersEmptyDescription")}
							actions={<ProviderConnectionDialog providers={metadata} />}
						/>
					) : (
						<div className="divide-y">
							{connections.data.data.connections.map((connection) => (
								<div key={connection.id} className="flex flex-wrap items-center gap-3 py-4 first:pt-0 last:pb-0">
									<ProviderBrand providerId={connection.providerId} />
									<div className="min-w-0 flex-1">
										<p className="font-medium">{connection.name}</p>
										<p className="text-muted-foreground text-xs wrap-anywhere">
											{[
												Object.hasOwn(providerLabelKeys, connection.providerId)
													? t(providerLabelKeys[connection.providerId])
													: null,
												connection.settings.baseURL?.replace(/^https?:\/\//, ""),
											]
												.filter(Boolean)
												.join(" · ")}
										</p>
									</div>
									<div className="text-right">
										<p className="text-muted-foreground text-xs">{t("aiConfiguration.requestLimit")}</p>
										<p className="text-sm">
											{connection.concurrencyLimit === 0
												? t("aiConfiguration.unlimited")
												: t("aiConfiguration.atOnce", { count: connection.concurrencyLimit })}
										</p>
									</div>
									<div className="flex">
										<ProviderConnectionDialog
											connection={connection}
											providers={metadata}
											embeddingConnectionId={saved.embedding?.connectionId}
										/>
										<RemoveConnection connection={connection} configuration={saved} />
									</div>
								</div>
							))}
						</div>
					)}
				</CardContent>
			</Card>
			<ModelsEditor configuration={saved} connections={connections.data.data.connections} providers={metadata} />
		</div>
	)
}
