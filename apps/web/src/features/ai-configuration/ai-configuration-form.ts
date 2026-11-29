import { sameStringRecord } from "@talqo/shared"

import type { AiProviderConfiguration, ModelDraft, ProviderConnection } from "./types.ts"

export function configurationToDraft(configuration: AiProviderConfiguration): ModelDraft {
	return {
		text: configuration.text ?? { connectionId: "", modelId: "", reasoningEffort: null },
		embedding: configuration.embedding ?? { connectionId: "", modelId: "", reasoningEffort: null },
		smallText: configuration.smallText,
	}
}

export function embeddingContextChanged(
	previous: ModelDraft["embedding"],
	next: ModelDraft["embedding"],
	connections: Array<ProviderConnection>,
) {
	const first = connections.find(({ id }) => id === previous.connectionId)
	const second = connections.find(({ id }) => id === next.connectionId)
	if (!first || !second) return previous.connectionId !== next.connectionId
	return (
		previous.modelId !== next.modelId ||
		first.providerId !== second.providerId ||
		!sameStringRecord(first.settings, second.settings)
	)
}

export function testSignature(draft: ModelDraft, connections: Array<ProviderConnection>) {
	return JSON.stringify([
		draft,
		(["text", "embedding", "smallText"] as const).map((role) => {
			const selection = draft[role]
			return selection ? connections.find(({ id }) => id === selection.connectionId)?.revision : null
		}),
	])
}
