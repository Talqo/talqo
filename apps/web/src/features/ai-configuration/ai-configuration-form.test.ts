import { describe, expect, it } from "bun:test"

import type { ProviderConnection } from "./types.ts"

import { configurationToDraft, embeddingContextChanged, testSignature } from "./ai-configuration-form"

const connection: ProviderConnection = {
	id: "one",
	name: "Provider",
	providerId: "openai",
	authMode: "static",
	settings: {},
	concurrencyLimit: 10,
	revision: 1,
	hasCredentials: true,
}

describe("AI model drafts", () => {
	it("stores inheritance as absence rather than copying the text model", () => {
		const draft = configurationToDraft({
			revision: 0,
			health: "unconfigured",
			text: null,
			embedding: null,
			smallText: null,
		})
		expect(draft.smallText).toBeNull()
		expect(draft.text.connectionId).toBe("")
	})
	it("warns for a changed effective embedding context but not a renamed or equivalent connection", () => {
		const first = { connectionId: "one", modelId: "embed" }
		const second = { ...connection, id: "two", name: "Renamed" }
		expect(embeddingContextChanged(first, { ...first, connectionId: "two" }, [connection, second])).toBe(false)
		expect(embeddingContextChanged(first, { ...first, modelId: "other" }, [connection])).toBe(true)
		expect(
			embeddingContextChanged(first, { ...first, connectionId: "two" }, [
				connection,
				{ ...second, settings: { project: "other" } },
			]),
		).toBe(true)
	})
	it("invalidates test results for relevant provider revisions and model changes only", () => {
		const draft = {
			text: { connectionId: "one", modelId: "text" },
			embedding: { connectionId: "one", modelId: "embed", reasoningEffort: null },
			smallText: null,
		}
		const signature = testSignature(draft, [connection])
		expect(testSignature(draft, [connection, { ...connection, id: "unused", revision: 5 }])).toBe(signature)
		expect(testSignature(draft, [{ ...connection, revision: 2 }])).not.toBe(signature)
		expect(testSignature({ ...draft, text: { ...draft.text, reasoningEffort: "high" } }, [connection])).not.toBe(
			signature,
		)
	})
})
