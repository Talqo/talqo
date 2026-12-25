import {
	getGetAgentUrl,
	getListAgentFilesUrl,
	getListAgentsUrl,
	getListAgentWebsitesUrl,
} from "@/api/generated/agent/agent"
import {
	getGetAnalysisItemsQueryKey,
	getGetAnalysisReportsUrl,
	getGetAnalysisReportUrl,
} from "@/api/generated/analysis/analysis"
import { getGetConversationUrl, getListConversationsUrl } from "@/api/generated/conversation/conversation"
import { getGetEmbedUrl, getListEmbedsUrl } from "@/api/generated/embed/embed"
import { getGetMyPermissionsUrl } from "@/api/generated/roles/roles"
import { getGetStatsOverviewUrl } from "@/api/generated/stats/stats"
import { QueryClient } from "@tanstack/react-query"
import { describe, expect, test } from "bun:test"

import { clearAgentContent } from "./clear-agent-content"

describe("clearAgentContent", () => {
	test("removes every protected agent, embed, conversation, and statistics query", () => {
		const client = new QueryClient()
		const protectedKeys: Array<ReadonlyArray<unknown>> = [
			[getGetAgentUrl("agent-1")],
			[getListAgentFilesUrl("agent-1")],
			[getListAgentWebsitesUrl("agent-1")],
			[getListEmbedsUrl()],
			[getGetEmbedUrl("embed-1")],
			[getListConversationsUrl()],
			[getGetConversationUrl("conversation-1")],
			[getGetStatsOverviewUrl(), { days: 7 }],
			[getGetAnalysisReportsUrl("agent-1"), { page: 1 }],
			[getGetAnalysisReportUrl("report-1")],
			getGetAnalysisItemsQueryKey("report-1", { kind: "finding", page: 1 }),
		]
		for (const key of protectedKeys) client.setQueryData(key, { private: true })

		clearAgentContent(client)

		for (const key of protectedKeys) expect(client.getQueryData(key)).toBeUndefined()
	})

	test("keeps unrelated and non-path cache entries", () => {
		const client = new QueryClient()
		const keptKeys = [
			[getGetMyPermissionsUrl()],
			[getListAgentsUrl()],
			["/api/agentsx"],
			["/api/embedsx"],
			["/api/statsx"],
			["/api/analysisx"],
			[42, "private"],
			[{ scope: "private" }],
		]
		for (const key of keptKeys) client.setQueryData(key, { private: true })

		clearAgentContent(client)

		for (const key of keptKeys) expect(client.getQueryData(key)).toEqual({ private: true })
	})
})
