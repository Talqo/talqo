import type { QueryClient } from "@tanstack/react-query"

import { getGetAnalysisReportsUrl, getGetAnalysisReportUrl } from "@/api/generated/analysis/analysis"

function sharedRoutePrefix(left: string, right: string): string {
	let end = 0
	const length = Math.min(left.length, right.length)
	while (end < length && left[end] === right[end]) end += 1
	return left.slice(0, end).replace(/\/$/, "")
}
const ANALYSIS_ROUTE_PREFIX = sharedRoutePrefix(getGetAnalysisReportsUrl(""), getGetAnalysisReportUrl(""))

// Lists and aggregates can combine agents, so loss of access evicts all protected agent content.
export function clearAgentContent(client: QueryClient): void {
	client.removeQueries({
		predicate: ({ queryKey }) => {
			const path = queryKey[0]
			if (typeof path !== "string") return false
			return (
				path.startsWith("/api/agents/") ||
				["/api/embeds", "/api/conversations", "/api/stats", ANALYSIS_ROUTE_PREFIX].some(
					(prefix) => path === prefix || path.startsWith(`${prefix}/`),
				)
			)
		},
	})
}
