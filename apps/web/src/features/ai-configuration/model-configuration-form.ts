import {
	getAiProviderConfiguration,
	getGetAiProviderConfigurationQueryKey,
	useSaveAiProviderConfiguration,
} from "@/api/generated/ai-providers/ai-providers.ts"
import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"

import type { AiProviderConfiguration, ProviderConnection } from "./types.ts"

import { configurationToDraft, embeddingContextChanged } from "./ai-configuration-form"

const CONFLICT_STATUS = 409

export function useModelDraft(configuration: AiProviderConfiguration, connections: Array<ProviderConnection>) {
	const client = useQueryClient()
	const [baseline, setBaseline] = useState(configuration)
	const [draft, setDraft] = useState(() => configurationToDraft(configuration))
	const [confirming, setConfirming] = useState(false)
	const [reloadError, setReloadError] = useState<unknown>(null)
	const [reloading, setReloading] = useState(false)
	const save = useSaveAiProviderConfiguration()
	const dirty = JSON.stringify(draft) !== JSON.stringify(configurationToDraft(baseline))
	const ready = [draft.text, draft.embedding, ...(draft.smallText ? [draft.smallText] : [])].every(
		(item) => item.modelId.trim() && connections.some(({ id }) => id === item.connectionId),
	)

	async function commit() {
		if (save.isPending) return
		try {
			const response = await save.mutateAsync({ data: { ...draft, expectedRevision: baseline.revision } })
			setBaseline(response.data)
			setDraft(configurationToDraft(response.data))
			setConfirming(false)
			await client.invalidateQueries({ queryKey: getGetAiProviderConfigurationQueryKey() })
		} catch {
			// The mutation owns the error shown next to the preserved draft.
		}
	}

	async function reload() {
		setReloading(true)
		setReloadError(null)
		try {
			const response = await client.fetchQuery({
				queryKey: getGetAiProviderConfigurationQueryKey(),
				queryFn: ({ signal }) => getAiProviderConfiguration({ signal }),
				staleTime: 0,
			})
			setBaseline(response.data)
			setDraft(configurationToDraft(response.data))
			save.reset()
		} catch (error) {
			setReloadError(error)
		} finally {
			setReloading(false)
		}
	}

	function submit() {
		if (!ready) return
		if (baseline.embedding && embeddingContextChanged(baseline.embedding, draft.embedding, connections))
			setConfirming(true)
		else void commit()
	}

	return {
		draft,
		setDraft,
		confirming,
		setConfirming,
		save,
		dirty,
		ready,
		reloadError,
		reloading,
		reload,
		commit,
		submit,
		conflict: configuration.revision !== baseline.revision || save.error?.status === CONFLICT_STATUS,
	}
}
