import { discoverAiProviderModels, discoverAiProviderReasoning } from "@/api/generated/ai-providers/ai-providers.ts"
import { Button } from "@talqo/ui/components/button"
import { Label } from "@talqo/ui/components/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@talqo/ui/components/select"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import type { ProviderConnection, ProviderMetadata, Selection } from "./types.ts"

import { ModelAutocomplete } from "./model-autocomplete"
import { ProviderBrand } from "./provider-brand"

export function ModelSelectionFields({
	modelRole: role,
	value,
	connections,
	providers,
	onChange,
	disabled = false,
}: {
	modelRole: "text" | "embedding" | "smallText"
	value: Selection
	connections: Array<ProviderConnection>
	providers: Array<ProviderMetadata>
	onChange: (selection: Selection) => void
	disabled?: boolean
}) {
	const { t } = useTranslation()
	const connection = connections.find(({ id }) => id === value.connectionId)
	const discovery = useQuery({
		queryKey: ["ai-connection-models", connection?.id, connection?.revision],
		queryFn: ({ signal }) => discoverAiProviderModels(value.connectionId, { signal }),
		enabled: !!connection && providers.some((provider) => provider.id === connection.providerId && provider.discovery),
		staleTime: Infinity,
		retry: false,
	})
	const prefix = `ai-${role}`
	return (
		<div className={role === "embedding" ? "grid gap-4 md:grid-cols-2" : "grid gap-4 md:grid-cols-3"}>
			<ConnectionSelector
				id={`${prefix}-connection`}
				role={role}
				value={value.connectionId}
				connections={connections}
				providers={providers}
				disabled={disabled}
				onChange={(connectionId) => onChange({ connectionId, modelId: "", reasoningEffort: null })}
			/>
			<div className="space-y-2">
				<Label htmlFor={`${prefix}-model`}>{t("aiConfiguration.model")}</Label>
				<ModelAutocomplete
					id={`${prefix}-model`}
					value={value.modelId}
					onChange={(modelId) => onChange({ ...value, modelId, reasoningEffort: null })}
					models={discovery.data?.data.models ?? null}
					loading={discovery.isFetching}
					disabled={disabled || !connection}
					required={!disabled}
					emptyLabel={t("aiConfiguration.discovery.noResults")}
					triggerLabel={t("aiConfiguration.discovery.showModels")}
				/>
				{discovery.isError && (
					<p className="text-muted-foreground text-xs">
						{t("aiConfiguration.discovery.unavailable")}{" "}
						<Button type="button" variant="link" size="sm" onClick={() => void discovery.refetch()}>
							{t("aiConfiguration.discovery.retry")}
						</Button>
					</p>
				)}
			</div>
			{role !== "embedding" && (
				<ReasoningField
					id={`${prefix}-reasoning`}
					connection={connection}
					value={value}
					disabled={disabled}
					onChange={onChange}
				/>
			)}
		</div>
	)
}

function ConnectionSelector({
	id,
	role,
	value,
	connections,
	providers,
	disabled,
	onChange,
}: {
	id: string
	role: "text" | "embedding" | "smallText"
	value: string
	connections: Array<ProviderConnection>
	providers: Array<ProviderMetadata>
	disabled: boolean
	onChange: (connectionId: string) => void
}) {
	const { t } = useTranslation()
	const available = connections.filter((item) =>
		providers
			.find((provider) => provider.id === item.providerId)
			?.roles.includes(role === "embedding" ? "embedding" : "text"),
	)
	const missing = value && !connections.some((connection) => connection.id === value)
	return (
		<div className="space-y-2">
			<Label htmlFor={id}>{t("aiConfiguration.fields.provider")}</Label>
			<Select
				value={value}
				disabled={disabled}
				onValueChange={(next) => {
					if (next !== null && next !== value) onChange(next)
				}}
			>
				<SelectTrigger id={id} className="w-full" aria-required>
					<SelectValue>
						{(selected: string) => {
							const item = connections.find((connection) => connection.id === selected)
							return (
								<span className="flex items-center gap-2">
									{item && <ProviderBrand providerId={item.providerId} />}
									{item?.name ??
										(selected ? t("aiConfiguration.connectionUnavailable") : t("aiConfiguration.chooseProvider"))}
								</span>
							)
						}}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{missing && (
						<SelectItem value={value} disabled>
							{t("aiConfiguration.connectionUnavailable")}
						</SelectItem>
					)}
					{available.map((item) => (
						<SelectItem key={item.id} value={item.id}>
							<span className="flex items-center gap-2">
								<ProviderBrand providerId={item.providerId} />
								{item.name}
							</span>
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	)
}

const REASONING_DEBOUNCE_MS = 400

function ReasoningField({
	id,
	connection,
	value,
	disabled,
	onChange,
}: {
	id: string
	connection?: ProviderConnection
	value: Selection
	disabled: boolean
	onChange: (selection: Selection) => void
}) {
	const { t } = useTranslation()
	const [settledModelId, setSettledModelId] = useState(value.modelId)
	useEffect(() => {
		const timer = setTimeout(() => setSettledModelId(value.modelId), REASONING_DEBOUNCE_MS)
		return () => clearTimeout(timer)
	}, [value.modelId])
	const reasoning = useQuery({
		queryKey: ["ai-connection-reasoning", connection?.id, connection?.revision, value.modelId],
		queryFn: ({ signal }) => discoverAiProviderReasoning(value.connectionId, { modelId: value.modelId }, { signal }),
		enabled: !!connection && !!value.modelId && settledModelId === value.modelId,
		staleTime: Infinity,
		retry: false,
	})
	const levels = reasoning.data?.data.levels ?? []
	return (
		<div className="space-y-2">
			<Label htmlFor={id}>{t("aiConfiguration.reasoning")}</Label>
			<ModelAutocomplete
				id={id}
				value={value.reasoningEffort ?? ""}
				onChange={(effort) => onChange({ ...value, reasoningEffort: effort.trim() || null })}
				models={levels.length ? levels : null}
				loading={reasoning.isFetching}
				placeholder={t("aiConfiguration.providerDefault")}
				disabled={disabled || !connection}
				emptyLabel={t("aiConfiguration.discovery.noResults")}
				triggerLabel={t("aiConfiguration.reasoningChoices")}
			/>
		</div>
	)
}
