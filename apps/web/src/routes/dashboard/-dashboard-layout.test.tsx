import type { Permission } from "@/features/permissions/require-permission"
import type { ReactNode } from "react"

import { json, type RecordedRequest, recordRequest } from "@/testing/api-responses"
import { act, createTestHarness, QueryClientProvider, settle } from "@/testing/component-harness"
import { afterEach, expect, mock, spyOn, test } from "bun:test"

const { DashboardLayout } = await import("./-dashboard-layout")
const { RoleAccessCard } = await import("@/features/roles/role-access-card")
const { requirePermission } = await import("@/features/permissions/require-permission")
const { LanguageProvider } = await import("@/lib/use-language")
const { ThemeProvider } = await import("@/lib/use-theme")
const { createRootRoute, createRoute, createRouter, createMemoryHistory, RouterProvider, Outlet } =
	await import("@tanstack/react-router")
const { PageHeader } = await import("@/components/page-header")
const { changeLanguage, t } = await import("i18next")

let harness: ReturnType<typeof createTestHarness> | undefined

afterEach(async () => {
	await harness?.dispose()
	harness = undefined
	mock.restore()
	window.localStorage.removeItem("talqo-language")
	document.documentElement.lang = "en"
	await changeLanguage("en")
})

type SessionMock = {
	agents?: Array<{ id: string; permissions: Array<string> }>
	permissions?: Array<string>
	user?: { mustChangePassword: boolean; username: string } | null
}

function mockSession({
	agents = [],
	permissions = ["admin"],
	user = { username: "Admin", mustChangePassword: false },
}: SessionMock = {}) {
	return spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) return json({ agents })
		return json(url.endsWith("/api/me/permissions") ? { permissions } : { user })
	}) as typeof fetch)
}

function mockAdminSession(permissions: Array<string> = ["admin"]) {
	return mockSession({ permissions })
}

function mockSignedInAdmin() {
	return mockAdminSession(["admin", "users:read", "roles:manage", "ai_provider:manage"])
}

function mockDeferredSession(deferred: {
	agents: ReturnType<typeof Promise.withResolvers<Response>>
	permissions: ReturnType<typeof Promise.withResolvers<Response>>
}) {
	return spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) return deferred.agents.promise
		if (url.endsWith("/api/me/permissions")) return deferred.permissions.promise
		return json({ user: { username: "Admin", mustChangePassword: false } })
	}) as typeof fetch)
}

async function resolveDeferredSession(deferred: {
	agents: ReturnType<typeof Promise.withResolvers<Response>>
	permissions: ReturnType<typeof Promise.withResolvers<Response>>
}) {
	await act(async () => deferred.agents.resolve(json({ agents: [] })))
	await act(async () =>
		deferred.permissions.resolve(json({ permissions: ["admin", "users:read", "roles:manage", "ai_provider:manage"] })),
	)
	await settle()
	await settle()
}

function navItems(host: HTMLElement): Array<string | null> {
	return [...host.querySelectorAll("aside nav a")].map((link) => link.textContent)
}

async function renderPage(content: ReactNode, permission?: Permission) {
	harness = createTestHarness()
	const { host, root, queryClient } = harness
	const route = createRootRoute({
		component: () => (
			<LanguageProvider>
				<ThemeProvider>
					<DashboardLayout>
						<Outlet />
					</DashboardLayout>
				</ThemeProvider>
			</LanguageProvider>
		),
	})
	const page = createRoute({
		getParentRoute: () => route,
		path: "/",
		beforeLoad: permission ? requirePermission(permission) : undefined,
		component: () => content,
	})
	const account = createRoute({
		getParentRoute: () => route,
		path: "/dashboard/account",
		component: () => <h1>{t("account.heading")}</h1>,
	})
	const users = createRoute({
		getParentRoute: () => route,
		path: "/dashboard/team",
		component: () => <h1>{t("nav.team")}</h1>,
	})
	const login = createRoute({
		getParentRoute: () => route,
		path: "/login",
		component: () => <h1>{t("auth.login.heading")}</h1>,
	})
	const router = createRouter({
		routeTree: route.addChildren([page, account, users, login]),
		history: createMemoryHistory(),
	})
	await act(async () =>
		root.render(
			<QueryClientProvider client={queryClient}>
				<RouterProvider router={router} />
			</QueryClientProvider>,
		),
	)
	await settle()
	await settle()
	return { host, queryClient, router }
}

async function openMobileNavigation(installSession: () => void = mockSignedInAdmin) {
	installSession()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const toggle = rendered.host.querySelector<HTMLButtonElement>(`button[aria-label="${t("header.toggleNavigation")}"]`)
	if (!toggle) throw new Error("Missing navigation toggle")
	await act(async () => toggle.click())
	return { rendered, toggle }
}

test("keeps global navigation and the current page when agent discovery fails", async () => {
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) return new Response(null, { status: 503 })
		return json(
			url.endsWith("/api/me/permissions")
				? { permissions: ["admin", "users:read", "ai_provider:manage"] }
				: { user: { username: "Admin" } },
		)
	}) as typeof fetch)
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const links = [...rendered.host.querySelectorAll("nav a")].map((link) => link.textContent)
	expect(links).toContain(t("nav.team"))
	expect(links).toContain(t("nav.aiConfiguration"))
	expect(links).toContain(t("nav.account"))
	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("account.heading"))
	expect(rendered.host.querySelector("[role=alert]")).not.toBeNull()
})

test("lets agent managers open agent pages before any agents exist", async () => {
	mockAdminSession(["agents:manage_all"])
	const rendered = await renderPage(<h1>{t("agents.heading")}</h1>, "agents:read")

	expect(navItems(rendered.host)).toEqual([
		t("nav.dashboard"),
		t("nav.agents"),
		t("nav.conversations"),
		t("nav.account"),
	])
	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("agents.heading"))
})

test("hides agent navigation and redirects an operator without agent access", async () => {
	mockAdminSession(["users:read"])
	const rendered = await renderPage(<h1>{t("agents.heading")}</h1>, "agents:read")

	expect(rendered.router.state.location.pathname).toBe("/dashboard/team")
	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("nav.team"))
	expect(navItems(rendered.host)).toEqual([t("nav.team"), t("nav.account")])
})

test("keeps the account name and log out in the sidebar footer", async () => {
	mockAdminSession()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const sidebar = rendered.host.querySelector("aside")
	const header = rendered.host.querySelector("header")
	const logout = [...rendered.host.querySelectorAll("button")].find(
		(button) => button.textContent === t("header.logout"),
	)
	expect(sidebar?.textContent).toContain("Admin")
	expect(logout && sidebar?.contains(logout)).toBe(true)
	expect(header?.contains(logout ?? null)).toBe(false)
})

test("links the brand in the sidebar and mobile header to the landing page", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const sidebarBrand = [...(rendered.host.querySelector("aside")?.querySelectorAll("a") ?? [])].find(
		(link) => link.textContent === t("common.appName"),
	)
	const headerBrand = rendered.host.querySelector(`header a[aria-label="${t("common.appName")}"]`)
	for (const brand of [sidebarBrand, headerBrand]) {
		expect(brand?.getAttribute("href")).toBe("https://talqo.chat")
		expect(brand?.querySelector("[data-slot=logo]")).not.toBeNull()
	}
})

test("keeps a placeholder account name when the session has no user", async () => {
	mockSession({ user: null })
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)

	expect(rendered.host.querySelector("aside")?.textContent).toContain("…")
})

test("shows only the navigation the operator's permissions and agents allow", async () => {
	mockSession({
		agents: [
			{ id: "agents", permissions: ["agents:read"] },
			{ id: "conversations", permissions: ["conversations:read"] },
			{ id: "stats", permissions: ["stats:read"] },
		],
		permissions: ["users:read"],
	})
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)

	expect(navItems(rendered.host)).toEqual([
		t("nav.dashboard"),
		t("nav.agents"),
		t("nav.conversations"),
		t("nav.team"),
		t("nav.account"),
	])
	expect(rendered.host.querySelector("nav [role='alert']")).toBeNull()
})

test("gives an admin every navigation item", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)

	expect(navItems(rendered.host)).toEqual([
		t("nav.dashboard"),
		t("nav.agents"),
		t("nav.conversations"),
		t("nav.team"),
		t("nav.aiConfiguration"),
		t("nav.account"),
	])
})

test("redirects a denied caller with no readable pages to the account", async () => {
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) return json({ agents: [] })
		return json(
			url.endsWith("/api/me/permissions")
				? { permissions: [] }
				: { user: { username: "Operator", mustChangePassword: false } },
		)
	}) as typeof fetch)
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>, "roles:manage")
	await settle()

	expect(rendered.router.state.location.pathname).toBe("/dashboard/account")
	expect(rendered.router.history.length).toBe(1)
	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("account.heading"))
	expect([...rendered.host.querySelectorAll("aside nav a")].map((link) => link.textContent)).toEqual([t("nav.account")])
})

test("marks only the navigation item for the current page as current", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	await act(async () => rendered.router.navigate({ to: "/dashboard/team" }))
	await settle()

	const current = [...rendered.host.querySelectorAll("aside nav a")]
		.filter((link) => link.getAttribute("aria-current") === "page")
		.map((link) => link.textContent)
	expect(current).toEqual([t("nav.team")])
})

test("logs out, clears protected caches, and returns to login", async () => {
	const requests: Array<RecordedRequest> = []
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		recordRequest(requests, input, init)
		if (url.endsWith("/api/auth/logout")) return new Response(null, { status: 204 })
		if (url.endsWith("/api/agents")) return json({ agents: [] })
		return json(
			url.endsWith("/api/me/permissions")
				? { permissions: ["admin"] }
				: { user: { username: "Admin", mustChangePassword: false } },
		)
	}) as typeof fetch)
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const logout = [...rendered.host.querySelectorAll<HTMLButtonElement>("aside button")].find(
		(button) => button.textContent === t("header.logout"),
	)
	if (!logout) throw new Error("Missing logout button")
	rendered.queryClient.setQueryData(["private"], { value: true })

	await act(async () => logout.click())
	await settle()
	await settle()

	expect(requests.map(({ method, url }) => ({ method, url }))).toContainEqual({
		method: "POST",
		url: "/api/auth/logout",
	})
	expect(rendered.router.state.location.pathname).toBe("/login")
	expect(rendered.queryClient.getQueryData(["private"])).toBeUndefined()
})

test("refreshes agent discovery only when the pathname changes", async () => {
	let agentRequests = 0
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) {
			agentRequests += 1
			return json({ agents: [] })
		}
		return json(
			url.endsWith("/api/me/permissions")
				? { permissions: ["admin"] }
				: { user: { username: "Admin", mustChangePassword: false } },
		)
	}) as typeof fetch)
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	expect(agentRequests).toBe(1)

	await act(async () => rendered.router.navigate({ to: "/", hash: "filtered" }))
	await settle()
	expect(agentRequests).toBe(1)

	await act(async () => rendered.router.navigate({ to: "/dashboard/team" }))
	await settle()
	expect(agentRequests).toBe(2)
})

test("announces loading until permissions and agents resolve", async () => {
	const permissions = Promise.withResolvers<Response>()
	const agents = Promise.withResolvers<Response>()
	mockDeferredSession({ agents, permissions })
	const rendered = await renderPage(<h1>{t("nav.team")}</h1>, "users:read")

	expect([...rendered.host.querySelectorAll("output")].map((output) => output.textContent)).toContain(t("auth.loading"))
	expect(rendered.host.querySelector("nav output")?.textContent).toBe(t("auth.loading"))
	expect(rendered.host.querySelector("h1")).toBeNull()

	await act(async () => agents.resolve(json({ agents: [] })))
	await settle()
	expect(rendered.host.querySelector("nav output")?.textContent).toBe(t("auth.loading"))
	expect(rendered.host.querySelector("h1")).toBeNull()

	await act(async () => permissions.resolve(json({ permissions: ["users:read"] })))
	await settle()
	await settle()

	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("nav.team"))
	expect(rendered.host.querySelector("main output")).toBeNull()
	expect(rendered.host.querySelector("nav output")).toBeNull()
})

test("retries a failed permission check from the navigation", async () => {
	let permissionsFail = true
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.endsWith("/api/agents")) return json({ agents: [] })
		if (url.endsWith("/api/me/permissions")) {
			if (permissionsFail)
				return json(
					{ code: "internal-server-error", type: "https://docs.talqo.chat/problems#internal-server-error" },
					500,
				)
			return json({ permissions: ["users:read"] })
		}
		return json({ user: { username: "Operator", mustChangePassword: false } })
	}) as typeof fetch)
	const rendered = await renderPage(<h1>{t("nav.team")}</h1>, "users:read")
	expect(rendered.host.textContent).toContain(t("problems.internal-server-error"))
	expect(rendered.host.querySelector("main [role='alert'] p")?.textContent).toBe(t("problems.internal-server-error"))

	permissionsFail = false
	const retry = [...rendered.host.querySelectorAll("button")].find((button) => button.textContent === t("common.retry"))
	if (!retry) throw new Error("Missing retry button")
	await act(async () => {
		retry.click()
	})
	await settle()
	await settle()

	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("nav.team"))
	expect(rendered.host.querySelector("[role='alert']")).toBeNull()
})

test("closes the mobile navigation on a same-page navigation", async () => {
	const { rendered } = await openMobileNavigation(mockAdminSession)
	expect(rendered.host.querySelector("#mobile-navigation")).not.toBeNull()
	await act(async () => rendered.router.navigate({ to: "/", hash: "filtered" }))
	await settle()
	expect(rendered.host.querySelector("#mobile-navigation")).toBeNull()
})

test("clears protected caches when access is revoked before the role refetch completes", async () => {
	let revoked = false
	let accessSignal: AbortSignal | null | undefined
	const roleResponse = Promise.withResolvers<Response>()
	spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (init?.method === "DELETE") {
			revoked = true
			return new Response(null, { status: 204 })
		}
		if (url.endsWith("/api/agents"))
			return json({ agents: revoked ? [] : [{ id: "agent", permissions: ["agents:read"] }] })
		if (url.endsWith("/api/me/permissions")) return json({ permissions: ["roles:manage", "users:read"] })
		if (url.endsWith("/api/roles/role/agents")) {
			if (revoked) {
				accessSignal = init?.signal
				return roleResponse.promise
			}
			return json({
				agents: [
					{
						id: "agent",
						name: "Agent",
						permissions: ["agents:read"],
						rolePermissions: ["agents:read"],
					},
				],
			})
		}
		return json({ user: { username: "Operator" } })
	}) as typeof fetch)
	const { host: container, queryClient } = await renderPage(
		<RoleAccessCard roleId="role" onDirtyChange={() => {}} />,
		"agents:read",
	)
	const protectedKeys = [
		["/api/agents/agent"],
		["/api/embeds/embed"],
		["/api/conversations/transcript"],
		["/api/stats"],
	]
	for (const key of protectedKeys) queryClient.setQueryData(key, { private: true })
	const remove = [...container.querySelectorAll("button")].find(
		(button) => button.textContent === t("agentAccess.remove"),
	)
	if (!remove) throw new Error("Missing removal button")
	await act(async () => remove.click())
	await settle()
	const confirm = [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")].find(
		(button) => button.textContent === t("agentAccess.remove"),
	)
	if (!confirm) throw new Error("Missing removal confirmation")
	await act(async () => confirm.click())
	await settle()
	await settle()
	expect(accessSignal?.aborted).toBe(true)
	for (const key of protectedKeys) expect(queryClient.getQueryData(key)).toBeUndefined()
	expect(container.querySelector("h1")?.textContent).toBe(t("nav.team"))
	await act(async () => roleResponse.resolve(json({ agents: [] })))
})

test("reflects the stored dashboard language on the document", async () => {
	window.localStorage.setItem("talqo-language", "cs")
	await changeLanguage()
	mockSignedInAdmin()
	await renderPage(<h1>{t("account.heading")}</h1>)
	expect(document.documentElement.lang).toBe("cs")
})

test("offers a skip link that targets the main region", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<h1>{t("account.heading")}</h1>)
	const skip = rendered.host.querySelector<HTMLAnchorElement>(`a[href="#dashboard-main"]`)
	expect(skip?.textContent).toBe(t("header.skipToContent"))
	expect(rendered.host.querySelector("main#dashboard-main")?.getAttribute("tabindex")).toBe("-1")
	expect(rendered.host.querySelector("main#dashboard-main")).not.toBeNull()
})

test("titles and focuses the page heading on route changes", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<PageHeader title={t("account.heading")} />)
	expect(rendered.host.querySelector("h1")?.textContent).toBe(t("account.heading"))
	expect(document.title).toBe(`${t("account.heading")} · Talqo`)

	await act(async () => rendered.router.navigate({ to: "/dashboard/team" }))
	await settle()
	await settle()

	const heading = rendered.host.querySelector("h1")
	expect(heading?.textContent).toBe(t("nav.team"))
	expect(document.title).toBe(`${t("nav.team")} · Talqo`)
	expect(document.activeElement).toBe(heading)
})

test("leaves focus alone when the heading changes after navigation", async () => {
	mockSignedInAdmin()
	const rendered = await renderPage(<PageHeader title={t("account.heading")} />)
	const toggle = rendered.host.querySelector<HTMLButtonElement>(`button[aria-label="${t("header.toggleNavigation")}"]`)
	const heading = rendered.host.querySelector("h1")
	if (!toggle || !heading) throw new Error("Missing navigation toggle or heading")
	toggle.focus()

	await act(async () => {
		heading.textContent = t("nav.team")
	})
	await settle()

	expect(document.title).toBe(`${t("nav.team")} · Talqo`)
	expect(document.activeElement).toBe(toggle)
})

test("focuses the first mobile link, closes on Escape, and returns focus to the toggle", async () => {
	const { rendered, toggle } = await openMobileNavigation()
	const firstLink = rendered.host.querySelector("#mobile-navigation a")
	expect(toggle.getAttribute("aria-expanded")).toBe("true")
	expect(document.activeElement).toBe(firstLink)

	await act(async () => {
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))
	})
	expect(rendered.host.querySelector("#mobile-navigation")).not.toBeNull()

	await act(async () => {
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
	})

	expect(rendered.host.querySelector("#mobile-navigation")).toBeNull()
	expect(toggle.getAttribute("aria-expanded")).toBe("false")
	expect(document.activeElement).toBe(toggle)
})

test("focuses the first mobile link when navigation arrives after opening", async () => {
	const permissions = Promise.withResolvers<Response>()
	const agents = Promise.withResolvers<Response>()
	const { rendered } = await openMobileNavigation(() => mockDeferredSession({ agents, permissions }))
	expect(rendered.host.querySelector("#mobile-navigation nav a")).toBeNull()

	await resolveDeferredSession({ agents, permissions })

	const firstLink = rendered.host.querySelector("#mobile-navigation nav a")
	if (!firstLink) throw new Error("Missing mobile navigation link")
	expect(document.activeElement).toBe(firstLink)
})

test("keeps focus inside the mobile panel when the user moves there before links arrive", async () => {
	const permissions = Promise.withResolvers<Response>()
	const agents = Promise.withResolvers<Response>()
	const { rendered } = await openMobileNavigation(() => mockDeferredSession({ agents, permissions }))
	const panel = rendered.host.querySelector("#mobile-navigation")
	const logout = [...(panel?.querySelectorAll("button") ?? [])].find(
		(button) => button.textContent === t("header.logout"),
	)
	if (!logout) throw new Error("Missing mobile logout button")
	await act(async () => logout.focus())
	expect(document.activeElement).toBe(logout)

	await resolveDeferredSession({ agents, permissions })

	expect(rendered.host.querySelector("#mobile-navigation nav a")).not.toBeNull()
	expect(document.activeElement).toBe(logout)
})

test("closes the mobile navigation when the page outside it is pressed", async () => {
	const { rendered, toggle } = await openMobileNavigation()
	expect(rendered.host.querySelector("#mobile-navigation")).not.toBeNull()

	const firstLink = rendered.host.querySelector("#mobile-navigation a")
	if (!firstLink) throw new Error("Missing mobile navigation link")
	await act(async () => {
		firstLink.dispatchEvent(new Event("pointerdown", { bubbles: true }))
	})
	expect(rendered.host.querySelector("#mobile-navigation")).not.toBeNull()

	await act(async () => {
		toggle.dispatchEvent(new Event("pointerdown", { bubbles: true }))
	})
	expect(rendered.host.querySelector("#mobile-navigation")).not.toBeNull()

	await act(async () => {
		document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
	})

	expect(rendered.host.querySelector("#mobile-navigation")).toBeNull()
	expect(document.activeElement).toBe(toggle)
})
