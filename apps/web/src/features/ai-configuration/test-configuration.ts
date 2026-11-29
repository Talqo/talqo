import type { TestAiProviderConfiguration200 } from "@/api/generated/models/ai-providers/testAiProviderConfiguration200.zod"

import { testAiProviderConfiguration } from "@/api/generated/ai-providers/ai-providers.ts"
import { useEffect, useRef, useState } from "react"

import type { ModelDraft, ProviderConnection } from "./types.ts"

import { testSignature } from "./ai-configuration-form"

export function useConfigurationTest(draft: ModelDraft, connections: Array<ProviderConnection>) {
	const [testing, setTesting] = useState(false)
	const [error, setError] = useState<unknown>(null)
	const [tested, setTested] = useState<{
		signature: string
		results: TestAiProviderConfiguration200["results"]
	} | null>(null)
	const controller = useRef<AbortController | null>(null)
	useEffect(() => () => controller.current?.abort(), [])
	const signature = testSignature(draft, connections)

	async function test() {
		if (controller.current) return
		const current = new AbortController()
		controller.current = current
		setTesting(true)
		setError(null)
		setTested(null)
		try {
			const response = await testAiProviderConfiguration(draft, { signal: current.signal })
			setTested({ signature, results: response.data.results })
		} catch (caught) {
			if (current.signal.aborted) {
				setTested({
					signature,
					results: (["text", "embedding", "smallText"] as const).flatMap((role) =>
						draft[role] ? [{ role, outcome: "cancelled" as const }] : [],
					),
				})
			} else setError(caught)
		} finally {
			setTesting(false)
			controller.current = null
		}
	}

	return {
		testing,
		error,
		results: tested?.signature === signature ? tested.results : null,
		test,
		cancel: () => controller.current?.abort(),
	}
}
