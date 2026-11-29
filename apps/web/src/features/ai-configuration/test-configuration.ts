import type { TestAiProviderConfiguration200 } from "@/api/generated/models/ai-providers/testAiProviderConfiguration200.zod"

import { testAiProviderConfiguration } from "@/api/generated/ai-providers/ai-providers.ts"
import { useEffect, useRef, useState } from "react"

import type { ModelDraft, ProviderConnection } from "./types.ts"

import { testSignature } from "./ai-configuration-form"

export type TestResult = TestAiProviderConfiguration200["results"][number]

export type TestedDraft = {
	signature: string
	results: Array<TestResult>
}

export function useConfigurationTest(draft: ModelDraft, connections: Array<ProviderConnection>) {
	const [testing, setTesting] = useState(false)
	const [tested, setTested] = useState<TestedDraft | null>(null)
	const controller = useRef<AbortController | null>(null)
	useEffect(() => () => controller.current?.abort(), [])
	const signature = testSignature(draft, connections)

	async function test(): Promise<TestedDraft | null> {
		if (controller.current) return null
		const current = new AbortController()
		controller.current = current
		setTesting(true)
		setTested(null)
		try {
			const response = await testAiProviderConfiguration(draft, { signal: current.signal })
			const result = { signature, results: response.data.results }
			setTested(result)
			return result
		} catch {
			if (current.signal.aborted) return null
			const result = {
				signature,
				results: (["text", "embedding", "smallText"] as const).flatMap((role) =>
					draft[role] ? [{ role, outcome: "rejected" as const }] : [],
				),
			}
			setTested(result)
			return result
		} finally {
			setTesting(false)
			controller.current = null
		}
	}

	return {
		testing,
		results: tested?.signature === signature ? tested.results : null,
		test,
		cancel: () => controller.current?.abort(),
	}
}
