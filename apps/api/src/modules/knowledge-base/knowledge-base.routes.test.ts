import { PROBLEM_CODES } from "@/http/problem.ts"
import { createWideEvents, type WideEvent } from "@/http/wide-event.ts"
import { OpenAPIHono } from "@hono/zod-openapi"
import { describe, expect, it } from "bun:test"

import { knowledgeBaseRoutes } from "./knowledge-base.routes.ts"
import { MAX_UPLOAD_BODY_BYTES } from "./knowledge-base.service.ts"

const AGENT_ID = "11111111-1111-4111-8111-111111111111"

describe("knowledge-base upload gate", () => {
	it("logs the agent ID when the body limit rejects before the access policy runs", async () => {
		const logged: Array<WideEvent> = []
		const app = new OpenAPIHono()
		app.use(
			"*",
			createWideEvents((event) => logged.push(event)),
		)
		app.route("/agents", knowledgeBaseRoutes)

		const form = new FormData()
		form.append("file", new File([new Uint8Array(MAX_UPLOAD_BODY_BYTES + 1)], "big.pdf", { type: "application/pdf" }))
		const response = await app.request(`/agents/${AGENT_ID}/files`, { method: "POST", body: form })

		expect(response.status).toBe(413)
		expect(logged).toHaveLength(1)
		expect(logged[0]).toMatchObject({
			"agent.id": AGENT_ID,
			"error.code": PROBLEM_CODES.PAYLOAD_TOO_LARGE,
			"http.route": "/agents/:agentId/files",
		})
	})
})
