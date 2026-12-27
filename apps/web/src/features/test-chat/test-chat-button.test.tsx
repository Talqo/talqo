import type { Root } from "react-dom/client"

import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "https://dashboard.example.com/" })
await import("@/lib/i18n")
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { t } = await import("i18next")
const { TestChatButton } = await import("./test-chat-button")
const { createRoot } = await import("react-dom/client")
const { act } = await import("react")

const AGENT_ID = "4d1f5e4e-6a8b-4c3e-9f0a-1b2c3d4e5f60"

type Boot = { mode: string; client: { dispose: () => void }; title?: string }

let host: HTMLElement
let root: Root
let calls: { mounts: Array<{ target: HTMLElement; boot: Boot }>; unmounts: number; disposes: number }

let chatScripts: Array<HTMLScriptElement>
const append = document.head.append.bind(document.head)

function installChatModule(): void {
	;(window as { TalqoWidgetChat?: unknown }).TalqoWidgetChat = {
		mount: (target: HTMLElement, boot: Boot) => {
			const dispose = boot.client.dispose
			boot.client.dispose = () => {
				calls.disposes += 1
				dispose()
			}
			calls.mounts.push({ target, boot })
		},
		unmount: () => {
			calls.unmounts += 1
		},
	}
}

function openButton(): HTMLButtonElement | null {
	return [...host.querySelectorAll("button")].find((button) => button.textContent === t("testChat.open")) ?? null
}

async function settle(event: "load" | "error") {
	await act(async () => {
		chatScripts.at(-1)?.dispatchEvent(new Event(event))
		await Bun.sleep(0)
	})
}

const devServer = import.meta.env.DEV

beforeEach(() => {
	// Builds load widget-chat.js; only the Vite dev server serves the chat as source.
	Reflect.set(import.meta.env, "DEV", false)
	calls = { mounts: [], unmounts: 0, disposes: 0 }
	chatScripts = []
	// Captured, not loaded: the test plays the browser's load or error event.
	document.head.append = (...nodes: Array<Node | string>) => {
		for (const node of nodes) {
			if (node instanceof HTMLScriptElement) chatScripts.push(node)
			else append(node)
		}
	}
	host = document.createElement("div")
	document.body.append(host)
	root = createRoot(host)
	act(() => root.render(<TestChatButton agentId={AGENT_ID} title="Support bot" />))
})

afterEach(() => {
	act(() => root.unmount())
	host.remove()
	document.head.append = append
	Reflect.deleteProperty(window, "TalqoWidgetChat")
	Reflect.set(import.meta.env, "DEV", devServer)
})

describe("TestChatButton", () => {
	test("mounts the widget's own chat bundle and disposes it with the page", async () => {
		await act(async () => openButton()?.click())
		installChatModule()
		await settle("load")

		expect(calls.mounts).toHaveLength(1)
		expect(calls.mounts[0]?.boot).toMatchObject({ mode: "connected", title: "Support bot" })
		expect(calls.mounts[0]?.target.isConnected).toBe(true)
		expect(openButton()).toBeNull()

		act(() => root.unmount())

		expect(calls.unmounts).toBe(1)
		expect(calls.disposes).toBe(1)
		expect(calls.mounts[0]?.target.isConnected).toBe(false)
		root = createRoot(host)
	})

	test("mounts nothing when the operator leaves the agent while the bundle loads", async () => {
		await act(async () => openButton()?.click())
		act(() => root.unmount())

		installChatModule()
		await settle("load")

		expect(calls.mounts).toHaveLength(0)
		root = createRoot(host)
	})

	test("reports a failed bundle load and loads again on the next click", async () => {
		await act(async () => openButton()?.click())
		await settle("error")

		expect(host.querySelector("[role=alert]")?.textContent).toBe(t("testChat.loadFailed"))

		await act(async () => openButton()?.click())
		installChatModule()
		await settle("load")

		const source = `${window.location.origin}/widget-chat.js`
		expect(chatScripts.map((script) => script.src)).toEqual([source, source])
		expect(calls.mounts).toHaveLength(1)
	})
})
