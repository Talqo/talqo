import { HTTP_STATUS } from "@/http/status.ts"
import { annotate } from "@/http/wide-event.ts"
import { OpenAPIHono } from "@hono/zod-openapi"

import * as contract from "./analysis.contract.ts"
import * as service from "./analysis.service.ts"

export const analysisRoutes = new OpenAPIHono()
	.openapi(contract.listReportsRoute, async (c) =>
		c.json(
			contract.reportsResponse.parse(
				await service.listReports({ agentId: c.req.valid("param").agentId, ...c.req.valid("query") }, c.get("user").id),
			),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.createReportRoute, async (c) => {
		const report = await service.createReport(
			{ agentId: c.req.valid("param").agentId, ...c.req.valid("json") },
			c.get("user").id,
		)
		annotate(c, { "analysis.report.id": report.id })
		return c.json(contract.reportResponse.parse({ report }), HTTP_STATUS.OK)
	})
	.openapi(contract.getReportRoute, async (c) =>
		c.json(
			contract.reportResponse.parse({
				report: await service.getReport(c.req.valid("param").reportId, c.get("user").id),
			}),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.listItemsRoute, async (c) => {
		const { kind, page } = c.req.valid("query")
		return c.json(
			contract.itemsResponse.parse(
				await service.listItems(c.req.valid("param").reportId, kind, page, c.get("user").id),
			),
			HTTP_STATUS.OK,
		)
	})
	.openapi(contract.evidenceRoute, async (c) => {
		const { reportId, itemId } = c.req.valid("param")
		return c.json(
			contract.evidenceResponse.parse(await service.itemEvidence(reportId, itemId, c.get("user").id)),
			HTTP_STATUS.OK,
		)
	})
	.openapi(contract.retryReportRoute, async (c) =>
		c.json(
			contract.reportResponse.parse({
				report: await service.retryReport(
					c.req.valid("param").reportId,
					c.req.valid("json").requestId,
					c.get("user").id,
				),
			}),
			HTTP_STATUS.OK,
		),
	)
	.openapi(contract.cancelReportRoute, async (c) =>
		c.json(
			contract.reportResponse.parse({
				report: await service.cancelReport(c.req.valid("param").reportId, c.get("user").id),
			}),
			HTTP_STATUS.OK,
		),
	)
