import { CreateAiProviderConnectionBody } from "@/api/generated/models/ai-providers/createAiProviderConnectionBody.zod"
import { SaveAiProviderConfigurationBody } from "@/api/generated/models/ai-providers/saveAiProviderConfigurationBody.zod"
import { UpdateAiProviderConnectionBody } from "@/api/generated/models/ai-providers/updateAiProviderConnectionBody.zod"
import { json } from "@/testing/api-responses"
import { act, createTestHarness, QueryClientProvider, settle } from "@/testing/component-harness"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import type { AiProviderConfiguration, ProviderConnection, ProviderMetadata } from "./types.ts"

const { AiConfigurationPage } = await import("./ai-configuration-page")
const { createRouter, createRootRoute, createMemoryHistory, RouterProvider } = await import("@tanstack/react-router")
const { t } = await import("i18next")
const provider: ProviderMetadata = {
	id: "openai",
	roles: ["text", "embedding"],
	authModes: ["static"],
	settingFields: ["project"],
	requiredSettingFields: [],
	credentialFields: ["apiKey"],
	requiredCredentialFields: ["apiKey"],
	discovery: true,
}
let harness: ReturnType<typeof createTestHarness>
let configuration: AiProviderConfiguration
let connections: Array<ProviderConnection>
let failedSave: boolean
let saves: Array<unknown>
let connectionSaves: Array<unknown>
let failedConnectionSave: boolean
let refreshGate: Promise<void> | undefined
let refreshed: Array<string>
let testResponse: (signal?: AbortSignal | null) => Promise<Response>
let testedDrafts: Array<unknown>

beforeEach(() => {
	failedSave = false
	saves = []
	connectionSaves = []
	failedConnectionSave = false
	refreshGate = undefined
	refreshed = []
	testedDrafts = []
	testResponse = async () =>
		json({
			results: [
				{ role: "text", outcome: "success" },
				{ role: "embedding", outcome: "success" },
			],
		})
	connections = [
		{
			id: "one",
			name: "Primary",
			providerId: "openai",
			authMode: "static",
			settings: {},
			hasCredentials: true,
			concurrencyLimit: 10,
			revision: 1,
		},
	]
	configuration = {
		revision: 1,
		health: "configured",
		text: { connectionId: "one", modelId: "chat", reasoningEffort: null },
		embedding: { connectionId: "one", modelId: "embed", reasoningEffort: null },
		smallText: null,
	}
	harness = createTestHarness({
		fetch: (async (request, init) => {
			const url = request instanceof Request ? request.url : request.toString()
			if (url === "/api/ai-providers") return json({ providers: [provider] })
			if (
				(url === "/api/ai-provider-connections" && init?.method === "POST") ||
				(url.startsWith("/api/ai-provider-connections/") && init?.method === "PUT")
			) {
				if (typeof init.body !== "string") throw new Error("Expected connection JSON")
				const body =
					init.method === "POST"
						? CreateAiProviderConnectionBody.parse(JSON.parse(init.body))
						: UpdateAiProviderConnectionBody.parse(JSON.parse(init.body))
				connectionSaves.push(body)
				if (failedConnectionSave) return json({ code: "configuration-conflict" }, 409)
				const saved: ProviderConnection = {
					id: init.method === "POST" ? "two" : "one",
					name: body.name,
					providerId: body.providerId,
					authMode: body.authMode,
					settings: body.settings,
					concurrencyLimit: body.concurrencyLimit,
					hasCredentials: true,
					revision: 2,
				}
				connections = [...connections.filter(({ id }) => id !== saved.id), saved]
				return json(saved)
			}
			if (url === "/api/ai-provider-connections") {
				refreshed.push("connections")
				await refreshGate
				return json({ connections })
			}
			if (url.endsWith("/models")) return json({ models: ["chat", "other"], revision: 1 })
			if (url === "/api/ai-provider-configuration" && init?.method === "PUT") {
				if (typeof init.body !== "string") throw new Error("Expected JSON request body")
				const body = SaveAiProviderConfigurationBody.parse(JSON.parse(init.body))
				saves.push(body)
				return failedSave
					? json({ code: "configuration-conflict" }, 409)
					: json({ ...configuration, ...body, revision: 2 })
			}
			if (url === "/api/ai-provider-configuration/test") {
				if (typeof init?.body !== "string") throw new Error("Expected draft JSON")
				testedDrafts.push(JSON.parse(init.body))
				return testResponse(init.signal)
			}
			if (url === "/api/ai-provider-configuration") {
				refreshed.push("configuration")
				await refreshGate
				return json(configuration)
			}
			throw new Error(`Unexpected request ${url}`)
		}) as typeof fetch,
	})
})
afterEach(async () => harness.dispose())

async function render() {
	const route = createRootRoute({ component: AiConfigurationPage })
	const router = createRouter({ routeTree: route, history: createMemoryHistory() })
	await act(async () =>
		harness.root.render(
			<QueryClientProvider client={harness.queryClient}>
				<RouterProvider router={router} />
			</QueryClientProvider>,
		),
	)
	await settle()
}
function input(id: string) {
	const element = document.getElementById(id)
	if (!(element instanceof HTMLInputElement)) throw new Error(`Missing ${id}`)
	return element
}
async function type(id: string, value: string) {
	await act(async () => {
		const element = input(id)
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value)
		element.dispatchEvent(new Event("input", { bubbles: true }))
	})
	await settle()
}
async function typeCharacter(id: string, character: string) {
	await act(async () => {
		const element = input(id)
		const next = element.value + character
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, next)
		element.dispatchEvent(new Event("input", { bubbles: true }))
	})
	await settle()
}
function button(name: string, scope: ParentNode = document) {
	const element = [...scope.querySelectorAll("button")].find(
		(item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name,
	)
	if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${name}`)
	return element
}
async function click(name: string, scope: ParentNode = document) {
	await act(async () => button(name, scope).click())
	await settle()
}
function dialog() {
	const element = document.querySelector('[role="dialog"]')
	if (!element) throw new Error("Missing connection dialog")
	return element
}
function status(title: string) {
	const section = [...document.querySelectorAll("section")].find(
		(item) => item.querySelector("h3")?.textContent === title,
	)
	return section?.querySelector(".sr-only")?.textContent ?? null
}
function liveRegion() {
	const element = document.querySelector('[aria-live="polite"]')
	if (!(element instanceof HTMLElement)) throw new Error("Missing test announcement")
	return element
}
function expectStatuses(text: string | null, embedding: string | null) {
	expect(status(t("aiConfiguration.textTitle"))).toBe(text)
	expect(status(t("aiConfiguration.embeddingTitle"))).toBe(embedding)
}
async function submitConnection() {
	await act(async () =>
		dialog()
			.querySelector("form")
			?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
	)
	await settle()
}

describe("connection-based AI configuration", () => {
	test("preserves model drafts across connection and settings refetches", async () => {
		await render()
		await type("ai-text-model", "draft-model")
		connections = connections.map((connection) => Object.assign({}, connection, { name: "Renamed", revision: 2 }))
		configuration = { ...configuration, revision: 2 }
		await act(async () => {
			await harness.queryClient.refetchQueries()
		})
		await settle()
		expect(input("ai-text-model").value).toBe("draft-model")
		expect(harness.host.textContent).toContain(t("aiConfiguration.revisionConflict"))
		await click(t("aiConfiguration.reloadSettings"), harness.host)
		expect(input("ai-text-model").value).toBe("chat")
	})
	test("renders a connection whose provider is not recognized", async () => {
		connections = connections.map((connection) =>
			Object.assign({}, connection, {
				providerId: "future-provider" as ProviderConnection["providerId"],
				settings: { baseURL: "https://example.test/v1" },
			}),
		)
		await render()
		expect(harness.host.textContent).toContain("Primary")
		expect(harness.host.textContent).toContain("example.test/v1")
		expect(harness.host.textContent).not.toContain(" · example.test/v1")
		// An unrecognized provider cannot be edited, but the connection can still be removed.
		expect(
			[...document.querySelectorAll("button")].some(
				(element) => element.getAttribute("aria-label") === t("aiConfiguration.editProviderNamed", { name: "Primary" }),
			),
		).toBe(false)
		button(t("aiConfiguration.removeProviderNamed", { name: "Primary" }))
	})
	test("keeps saved settings without reporting a conflict from a stale read", async () => {
		await render()
		await type("ai-text-reasoning", "custom-effort")
		await act(async () =>
			harness.host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
		)
		await settle()
		expect(saves).toHaveLength(1)
		configuration = { ...configuration, revision: 1 }
		await act(async () => {
			await harness.queryClient.refetchQueries()
		})
		await settle()
		expect(harness.host.textContent).not.toContain(t("aiConfiguration.revisionConflict"))
		expect(input("ai-text-reasoning").value).toBe("custom-effort")
	})
	test("keeps failed saves and custom reasoning in the draft", async () => {
		await render()
		failedSave = true
		await type("ai-text-reasoning", "custom-effort")
		await act(async () =>
			harness.host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
		)
		await settle()
		expect(input("ai-text-reasoning").value).toBe("custom-effort")
		expect(saves).toHaveLength(1)
		expect(saves[0]).toMatchObject({ text: { reasoningEffort: "custom-effort" }, smallText: null })
	})
	test("marks required model fields and leaves reasoning optional", async () => {
		await render()
		expect(input("ai-text-model").required).toBe(true)
		expect(input("ai-text-reasoning").required).toBe(false)
		expect(document.getElementById("ai-text-connection")?.getAttribute("aria-required")).toBe("true")
	})
	test("keeps spaces while typing a reasoning effort and trims it on blur", async () => {
		await render()
		for (const character of "high effort ") await typeCharacter("ai-text-reasoning", character)
		expect(input("ai-text-reasoning").value).toBe("high effort ")
		await act(async () => input("ai-text-reasoning").dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
		await settle()
		expect(input("ai-text-reasoning").value).toBe("high effort")
	})
	test("drops a whitespace-only reasoning effort before testing", async () => {
		await render()
		await type("ai-text-reasoning", "   ")
		expect(input("ai-text-reasoning").value).toBe("")
		await act(async () =>
			harness.host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
		)
		await settle()
		expect(testedDrafts).toEqual([
			{
				text: { connectionId: "one", modelId: "chat", reasoningEffort: null },
				embedding: { connectionId: "one", modelId: "embed", reasoningEffort: null },
				smallText: null,
			},
		])
	})
	test("never renders saved credentials in the model container", async () => {
		await render()
		expect(harness.host.querySelector('input[type="password"]')).toBeNull()
		expect(document.getElementById("ai-smallText-model")).toBeNull()
		expect(harness.host.textContent).toContain(t("aiConfiguration.sameAsText"))
	})
	test("sends whitespace-only credentials instead of omitting them", async () => {
		await render()
		await click(t("aiConfiguration.addProvider"))
		await type("connection-name", "Spaces")
		await type("connection-apiKey", "   ")
		await submitConnection()
		expect(connectionSaves[0]).toMatchObject({ credentials: { apiKey: "   " } })
	})
	test("keeps the small text model off by default and restores inheritance", async () => {
		await render()
		expect(harness.host.textContent).toContain(`Primary · chat · ${t("aiConfiguration.providerDefault")}`)
		await click(t("aiConfiguration.chooseDifferentModel"))
		expect(input("ai-smallText-model").value).toBe("")
		await type("ai-smallText-model", "fast")
		testResponse = async () =>
			json({
				results: [
					{ role: "text", outcome: "success" },
					{ role: "embedding", outcome: "success" },
					{ role: "smallText", outcome: "success" },
				],
			})
		await act(async () =>
			harness.host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
		)
		await settle()
		expect(saves[0]).toMatchObject({ smallText: { connectionId: "one", modelId: "fast", reasoningEffort: null } })
		await click(t("aiConfiguration.useTextModel"))
		expect(document.getElementById("ai-smallText-model")).toBeNull()
		expect(harness.host.textContent).toContain(`Primary · chat · ${t("aiConfiguration.providerDefault")}`)
	})
	test("adds a connection without losing model edits and stays busy until both queries refresh", async () => {
		await render()
		await type("ai-text-model", "draft-model")
		await click(t("aiConfiguration.addProvider"))
		expect(input("connection-limit").value).toBe("10")
		expect(input("connection-apiKey").required).toBe(true)
		await type("connection-name", "Backup")
		await type("connection-apiKey", "new-secret")
		await type("connection-limit", "0")
		const refresh = Promise.withResolvers<void>()
		refreshGate = refresh.promise
		refreshed = []
		await submitConnection()
		expect(connectionSaves).toEqual([
			{
				name: "Backup",
				providerId: "openai",
				authMode: "static",
				settings: {},
				concurrencyLimit: 0,
				credentials: { apiKey: "new-secret" },
			},
		])
		expect(refreshed.toSorted()).toEqual(["configuration", "connections"])
		expect(button(t("common.cancel"), dialog()).disabled).toBe(true)
		await act(async () => {
			dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
			dialog()
				.querySelector("form")
				?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
		})
		expect(connectionSaves).toHaveLength(1)
		expect(document.querySelector('[role="dialog"]')).not.toBeNull()
		await act(async () => refresh.resolve())
		await settle()
		expect(document.querySelector('[role="dialog"]')).toBeNull()
		expect(harness.host.textContent).toContain("Backup")
		expect(input("ai-text-model").value).toBe("draft-model")
	})
	test("edits names without submitting secrets and clears replacement secrets on reopen", async () => {
		await render()
		const edit = t("aiConfiguration.editProviderNamed", { name: "Primary" })
		await click(edit)
		expect(document.getElementById("connection-apiKey")).toBeNull()
		expect(dialog().textContent).toContain(t("aiConfiguration.fields.apiKey"))
		expect(dialog().textContent).toContain(t("aiConfiguration.savedCredentials"))
		await click(t("aiConfiguration.replaceCredentials"), dialog())
		expect(input("connection-apiKey").value).toBe("")
		expect(input("connection-apiKey").required).toBe(true)
		expect(document.getElementById("connection-provider")?.hasAttribute("disabled")).toBe(true)
		expect(document.getElementById("connection-provider")?.textContent).toContain(t("aiConfiguration.providers.openai"))
		expect(document.getElementById("connection-provider")?.querySelector("img")).not.toBeNull()
		await type("connection-apiKey", "discarded-secret")
		await click(t("common.cancel"), dialog())
		await click(edit)
		expect(document.getElementById("connection-apiKey")).toBeNull()
		await click(t("aiConfiguration.replaceCredentials"), dialog())
		expect(input("connection-apiKey").value).toBe("")
		await type("connection-name", "Renamed")
		await submitConnection()
		expect(connectionSaves).toEqual([
			{
				name: "Renamed",
				providerId: "openai",
				authMode: "static",
				settings: {},
				concurrencyLimit: 10,
				expectedRevision: 1,
			},
		])
		expect(harness.host.textContent).toContain("Renamed")
	})
	test("stops sending a typed secret once the credential fields hide", async () => {
		connections = connections.map((connection) => ({ ...connection, settings: { project: "kept" } }))
		await render()
		await click(t("aiConfiguration.editProviderNamed", { name: "Primary" }))
		await type("connection-project", "temporary")
		await type("connection-apiKey", "stale-secret")
		expect(input("connection-apiKey").value).toBe("stale-secret")
		await type("connection-project", "kept")
		expect(document.getElementById("connection-apiKey")).toBeNull()
		await submitConnection()
		expect(connectionSaves).toEqual([
			{
				name: "Primary",
				providerId: "openai",
				authMode: "static",
				settings: { project: "kept" },
				concurrencyLimit: 10,
				expectedRevision: 1,
			},
		])
	})
	test("retains a failed replacement draft across refetches and reloads only explicitly", async () => {
		await render()
		await type("ai-text-reasoning", "custom-effort")
		await click(t("aiConfiguration.editProviderNamed", { name: "Primary" }))
		await type("connection-project", "new-project")
		expect(input("connection-apiKey").required).toBe(true)
		await type("connection-apiKey", "replacement-secret")
		failedConnectionSave = true
		await submitConnection()
		expect(connectionSaves[0]).toMatchObject({
			expectedRevision: 1,
			settings: { project: "new-project" },
			credentials: { apiKey: "replacement-secret" },
		})
		expect(dialog().querySelector('[role="alert"]')).not.toBeNull()
		connections = connections.map((connection) => ({ ...connection, name: "Remote name", revision: 3 }))
		await act(async () => {
			await harness.queryClient.refetchQueries()
		})
		await settle()
		expect(input("connection-name").value).toBe("Primary")
		expect(input("connection-project").value).toBe("new-project")
		expect(input("connection-apiKey").value).toBe("replacement-secret")
		await click(t("aiConfiguration.reloadSettings"), dialog())
		expect(input("connection-name").value).toBe("Remote name")
		expect(input("connection-project").value).toBe("")
		expect(document.getElementById("connection-apiKey")).toBeNull()
		failedConnectionSave = false
		await click(t("aiConfiguration.replaceCredentials"), dialog())
		await type("connection-apiKey", "new-replacement")
		await submitConnection()
		expect(connectionSaves[1]).toMatchObject({
			expectedRevision: 3,
			settings: {},
			credentials: { apiKey: "new-replacement" },
		})
		expect(document.querySelector('[role="dialog"]')).toBeNull()
		expect(input("ai-text-reasoning").value).toBe("custom-effort")
	})
	test("tests the unsaved draft, shows a status per model, and hides stale results", async () => {
		await render()
		await type("ai-text-reasoning", "custom-effort")
		await click(t("aiConfiguration.testConfiguration"))
		expect(testedDrafts).toEqual([
			{
				text: { connectionId: "one", modelId: "chat", reasoningEffort: "custom-effort" },
				embedding: { connectionId: "one", modelId: "embed", reasoningEffort: null },
				smallText: null,
			},
		])
		expect(saves).toHaveLength(0)
		expectStatuses(t("aiConfiguration.testSuccess"), t("aiConfiguration.testSuccess"))
		expect(liveRegion().textContent).toContain(t("aiConfiguration.testSuccess"))
		await type("ai-text-model", "another-draft")
		expect(liveRegion().textContent).toBe("")
		expectStatuses(null, null)
		expect(input("ai-text-reasoning").value).toBe("")
		await click(t("aiConfiguration.testConfiguration"))
		connections = connections.map((connection) => Object.assign({}, connection, { revision: 2 }))
		await act(async () => {
			await harness.queryClient.refetchQueries()
		})
		await settle()
		expect(liveRegion().textContent).toBe("")
		expectStatuses(null, null)
		expect(input("ai-text-model").value).toBe("another-draft")
	})
	test("tests the draft before saving and blocks a failing save", async () => {
		await render()
		testResponse = async () =>
			json({
				results: [
					{ role: "text", outcome: "success" },
					{ role: "embedding", outcome: "timeout" },
				],
			})
		await type("ai-text-reasoning", "custom-effort")
		await click(t("aiConfiguration.testAndSave"))
		expect(testedDrafts).toHaveLength(1)
		expect(saves).toHaveLength(0)
		expectStatuses(t("aiConfiguration.testSuccess"), t("aiConfiguration.testFailed"))
		expect(input("ai-text-reasoning").value).toBe("custom-effort")
		testResponse = async () =>
			json({
				results: [
					{ role: "text", outcome: "success" },
					{ role: "embedding", outcome: "success" },
				],
			})
		await click(t("aiConfiguration.testAndSave"))
		expect(testedDrafts).toHaveLength(2)
		expect(saves).toHaveLength(1)
		expect(saves[0]).toMatchObject({ text: { reasoningEffort: "custom-effort" }, smallText: null })
	})
	test("cancels draft tests without saving or losing input", async () => {
		await render()
		await type("ai-text-model", "cancelled-draft")
		const region = liveRegion()
		await click(t("aiConfiguration.testConfiguration"))
		expectStatuses(t("aiConfiguration.testSuccess"), t("aiConfiguration.testSuccess"))
		testResponse = (signal) =>
			new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true })
			})
		await click(t("aiConfiguration.testConfiguration"))
		expect(button(t("aiConfiguration.testing")).disabled).toBe(true)
		expect(liveRegion()).toBe(region)
		expect(region.textContent).toBe("")
		await click(t("common.cancel"), harness.host)
		expect(liveRegion().textContent).toBe("")
		expectStatuses(null, null)
		expect(input("ai-text-model").value).toBe("cancelled-draft")
		expect(saves).toHaveLength(0)
	})
	test("discards late test results for a changed draft and preserves input after request failures", async () => {
		await render()
		const response = Promise.withResolvers<Response>()
		testResponse = () => response.promise
		await click(t("aiConfiguration.testAndSave"))
		await type("ai-text-model", "changed-while-testing")
		await act(async () =>
			response.resolve(
				json({
					results: [
						{ role: "text", outcome: "rejected" },
						{ role: "embedding", outcome: "success" },
					],
				}),
			),
		)
		await settle()
		expect(liveRegion().textContent).toBe("")
		expectStatuses(null, null)
		expect(saves).toHaveLength(0)
		testResponse = async () => json({ code: "internal-error" }, 500)
		await click(t("aiConfiguration.testConfiguration"))
		expectStatuses(t("aiConfiguration.testFailed"), t("aiConfiguration.testFailed"))
		expect(harness.host.querySelector('[role="alert"]')).toBeNull()
		expect(input("ai-text-model").value).toBe("changed-while-testing")
		expect(saves).toHaveLength(0)
	})
})
