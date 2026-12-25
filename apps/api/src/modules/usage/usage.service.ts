import type { ProviderUsage } from "./usage-normalization.ts"

import { isTokenCount, normalizeUsage } from "./usage-normalization.ts"
import * as repository from "./usage.repository.ts"
export { estimateTokens, normalizeUsage } from "./usage-normalization.ts"
export type { ProviderUsage } from "./usage-normalization.ts"
export { getDailyUsageTotalsByAgent } from "./usage.repository.ts"

export type UsageAttribution =
	| { purpose: "chat"; agentId: string; conversationId: string; generationAttemptId: string }
	| { purpose: "analysis"; agentId: string; reportId: string; stage: string }
	| { purpose: "knowledge-base"; agentId: string; stage: "ingestion" | "retrieval" }
	| { purpose: "configuration" }

export async function startUsage(input: UsageAttribution & { provider: string; model: string }): Promise<string> {
	const id = crypto.randomUUID()
	await repository.startUsage({ ...input, id, outcome: "running", source: "unavailable" })
	return id
}

export async function finishUsage(
	id: string,
	input: {
		outcome: "completed" | "failed" | "cancelled"
		result?: { inputText: string; outputText: string; usage?: ProviderUsage }
	},
): Promise<void> {
	const { result } = input
	const reported = result && [result.usage?.inputTokens, result.usage?.outputTokens].every(isTokenCount)
	let source: "reported" | "estimated" | "unavailable" = "unavailable"
	if (result) source = reported ? "reported" : "estimated"
	await repository.finishUsage(id, {
		outcome: input.outcome,
		...(result ? normalizeUsage(result) : { inputTokens: null, outputTokens: null }),
		source,
	})
}
