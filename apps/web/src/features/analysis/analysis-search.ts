import { parseDaysParam, type StatsDays } from "@/features/statistics/ranges"
import { z } from "zod"

export type AnalysisSearch = {
	agent?: string
	days?: StatsDays
	report?: string
	findingsPage?: number
	questionsPage?: number
	historyPage?: number
}
function page(value: unknown) {
	const parsed = Number(value)
	return Number.isSafeInteger(parsed) && parsed > 1 ? parsed : undefined
}
function identifier(value: unknown) {
	const parsed = z.uuid().safeParse(value)
	return parsed.success ? parsed.data : undefined
}
export function parseAnalysisSearch(search: Record<string, unknown>): AnalysisSearch {
	return {
		agent: identifier(search.agent),
		days: parseDaysParam(search.days),
		report: identifier(search.report),
		findingsPage: page(search.findingsPage),
		questionsPage: page(search.questionsPage),
		historyPage: page(search.historyPage),
	}
}
