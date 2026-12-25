import type { QueryClient } from "@tanstack/react-query"

import { getListAgentsUrl } from "@/api/generated/agent/agent"
import { getGetAnalysisReportsUrl, getGetAnalysisReportUrl } from "@/api/generated/analysis/analysis"
import { getListConversationsUrl } from "@/api/generated/conversation/conversation"
import { getListEmbedsUrl } from "@/api/generated/embed/embed"
import { getGetStatsOverviewUrl } from "@/api/generated/stats/stats"

function sharedRoutePrefix(left: string, right: string): string {
	let end = 0
	const length = Math.min(left.length, right.length)
	while (end < length && left[end] === right[end]) end += 1
	return left.slice(0, end).replace(/\/$/, "")
}
const AGENTS_ROUTE_PREFIX = getListAgentsUrl()
const PROTECTED_ROUTE_PREFIXES = [
	getListEmbedsUrl(),
	getListConversationsUrl(),
	getGetStatsOverviewUrl(),
	sharedRoutePrefix(getGetAnalysisReportsUrl(""), getGetAnalysisReportUrl("")),
]

// Lists and aggregates can combine agents, so loss of access evicts all protected agent content.
export function clearAgentContent(client: QueryClient): void {
	client.removeQueries({
		predicate: ({ queryKey }) => {
			const path = queryKey[0]
			if (typeof path !== "string") return false
			return (
				path.startsWith(`${AGENTS_ROUTE_PREFIX}/`) ||
				PROTECTED_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
			)
		},
	})
}
