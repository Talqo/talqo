import type { ProviderUsage } from "./usage-normalization.ts"
import type { UsageRecord } from "./usage.repository.ts"

import { normalizeUsage } from "./usage-normalization.ts"
import * as repository from "./usage.repository.ts"
export { estimateTokens, normalizeUsage } from "./usage-normalization.ts"
export type { ProviderUsage } from "./usage-normalization.ts"
export { getDailyUsageTotalsByAgent } from "./usage.repository.ts"

export async function recordUsage(value: UsageRecord): Promise<void> {
	return repository.recordUsage(value)
}

export async function recordAnalysisUsage(input: {
	id: string
	reportId: string
	agentId: string
	stage: string
	provider: string
	model: string
	outcome: "running" | "completed" | "failed" | "cancelled"
	result?: { inputText: string; outputText: string; usage: ProviderUsage }
}): Promise<void> {
	const { result, ...identity } = input
	const reported =
		result &&
		[result.usage.inputTokens, result.usage.outputTokens].every(
			(value) => Number.isSafeInteger(value) && value !== undefined && value >= 0,
		)
	let source: "reported" | "estimated" | "unavailable" = "unavailable"
	if (result) source = reported ? "reported" : "estimated"
	await repository.recordAnalysisUsage({
		...identity,
		...(result ? normalizeUsage(result) : { inputTokens: null, outputTokens: null }),
		source,
	})
}
