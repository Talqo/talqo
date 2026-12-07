import { z } from "zod"

export const FIRST_ANALYSIS_QUESTION = "Can product 01 be delivered abroad?"
const QUESTION_COUNT = 21
const PRODUCT_NUMBER_WIDTH = 2
export const ANALYSIS_QUESTIONS = Array.from(
	{ length: QUESTION_COUNT },
	(_, index) => `Can product ${String(index + 1).padStart(PRODUCT_NUMBER_WIDTH, "0")} be delivered abroad?`,
)
const sources = z.array(z.object({ id: z.string(), role: z.string(), text: z.string(), outcome: z.string() }).strict())
const groupInput = z.object({ items: z.array(z.object({ id: z.string(), text: z.string() })) })
const groupTitle = z.object({ title: z.string() })
const mergeInput = z.object({
	pairs: z.array(z.object({ first: z.string(), second: z.string(), a: groupTitle, b: groupTitle })),
})

export function analysisResponse(messages: Array<{ role: string; content: unknown }>): object | undefined {
	const instruction = messages.find((message) => message.role === "system")?.content
	if (
		typeof instruction !== "string" ||
		!["Analyze the recorded", "Group equivalent", "Decide which"].some((prefix) => instruction.startsWith(prefix))
	)
		return undefined
	const text = messages.at(-1)?.content
	if (typeof text !== "string") throw new Error("Missing analysis input")
	const input: unknown = JSON.parse(text)
	if (instruction.startsWith("Analyze the recorded")) {
		const snapshot = sources.parse(input)
		const needs = ANALYSIS_QUESTIONS.flatMap((question, index) => {
			const message = snapshot.find((entry) => entry.role === "user" && entry.text.includes(question))
			return message
				? [{ id: `n${index + 1}`, text: question, evidence: [{ messageId: message.id, quote: question }] }]
				: []
		})
		const first = needs.find((need) => need.text === FIRST_ANALYSIS_QUESTION)
		const answer = snapshot.find((message) => message.role === "assistant" && message.text === "Recorded answer.")
		return {
			needs,
			observations:
				first && answer
					? [
							{
								id: "o1",
								category: "no_answer",
								text: "International delivery question unanswered",
								advice: "Provide international delivery information.",
								needIds: [first.id],
								evidence: [...first.evidence, { messageId: answer.id, quote: answer.text }],
							},
						]
					: [],
		}
	}
	if (instruction.startsWith("Group equivalent")) {
		const { items } = groupInput.parse(input)
		return {
			groups: [...Map.groupBy(items, (item) => item.text)].map(([title, members]) => ({
				title,
				explanation: "Customers asked about this delivery option.",
				advice: "",
				sourceIds: members.map((item) => item.id),
			})),
		}
	}
	return {
		equivalentPairs: mergeInput
			.parse(input)
			.pairs.filter((pair) => pair.a.title === pair.b.title)
			.map(({ first, second }) => ({ first, second })),
	}
}
