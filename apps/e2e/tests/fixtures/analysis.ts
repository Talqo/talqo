import { z } from "zod"

export const FIRST_ANALYSIS_QUESTION = "Do you ship internationally?"
const INTERNATIONAL_ANSWER = "International delivery information is not available."
const answeredQuestions = [
	{ question: "How much does delivery cost?", answer: "Delivery costs 5 euros." },
	{ question: "How long does delivery take?", answer: "Delivery takes 2 to 3 business days." },
	{ question: "How can I track my order?", answer: "The dispatch email contains your tracking link." },
	{ question: "How long do I have to return an item?", answer: "You can return an item within 30 days of delivery." },
	{ question: "When will my refund arrive?", answer: "Refunds arrive within 5 business days after return approval." },
	{ question: "Can I collect my order?", answer: "You can collect your order at our shop." },
	{ question: "Which payment methods do you accept?", answer: "We accept payment cards and bank transfers." },
	{ question: "Is gift wrapping available?", answer: "Gift wrapping is available at checkout for 3 euros." },
	{
		question: "How do I make a warranty claim?",
		answer: "Email support with your order number and a photo of the fault.",
	},
]
export const ANALYSIS_QUESTIONS = [FIRST_ANALYSIS_QUESTION, ...answeredQuestions.map(({ question }) => question)]
export function analysisChatAnswer(text: string): string {
	return [
		INTERNATIONAL_ANSWER,
		...answeredQuestions.filter(({ question }) => text.includes(question)).map(({ answer }) => answer),
	].join(" ")
}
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
		const answer = snapshot.find(
			(message) => message.role === "assistant" && message.text.includes(INTERNATIONAL_ANSWER),
		)
		return {
			needs,
			observations:
				first && answer
					? [
							{
								id: "o1",
								category: "no_answer",
								text: "International delivery details unavailable",
								advice: "Provide international delivery information.",
								needIds: [first.id],
								evidence: [...first.evidence, { messageId: answer.id, quote: INTERNATIONAL_ANSWER }],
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
				explanation: "Customers asked about this policy or service.",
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
