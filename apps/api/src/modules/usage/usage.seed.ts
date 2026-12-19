import type { SeededAttempt } from "@/modules/conversation/conversation.seed.ts"

import { db } from "@/db/client.ts"

import { usageRecord } from "./usage.schema.ts"

// Meters the attempts the conversation seed planted; empty input means the fixtures already ran.
export async function seed(attempts: Array<SeededAttempt>): Promise<void> {
	if (attempts.length === 0) return
	await db.insert(usageRecord).values(
		attempts.map((attempt) => ({
			...attempt,
			id: attempt.generationAttemptId,
			purpose: "chat",
			source: "estimated" as const,
			provider: "seed",
			model: "chat-model",
		})),
	)
}
