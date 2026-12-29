import { type ChatClient, createChatClient } from "@talqo/sdk"
import { DEFAULT_WIDGET_APPEARANCE, type WidgetAppearance } from "@talqo/shared/widget-appearance"
import { Button } from "@talqo/ui/components/button"
import { MessageSquare } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { createTestChatTransport } from "./test-chat-transport"

/** The widget's chat bundle contract: the same file and mount call the embed loader uses. */
type WidgetChatModule = {
	mount: (
		target: HTMLElement,
		boot: { mode: "connected"; client: ChatClient; appearance: WidgetAppearance; title?: string },
	) => void
	unmount: () => void
}

function widgetUrl(path: string): string {
	const loaderUrl = import.meta.env.VITE_WIDGET_CDN_URL ?? `${window.location.origin}/widget.js`
	return new URL(path, loaderUrl).toString()
}

/** Loads the customer-facing chat bundle, so the operator tests the exact chat visitors get. */
function loadWidgetChat(): Promise<WidgetChatModule> {
	// The widget's Vite dev server serves the chat entry as source; only builds emit widget-chat.js.
	if (import.meta.env.DEV) return import(/* @vite-ignore */ widgetUrl("src/chat.tsx"))
	const globals = window as { TalqoWidgetChat?: WidgetChatModule }
	if (globals.TalqoWidgetChat) return Promise.resolve(globals.TalqoWidgetChat)
	return new Promise((resolve, reject) => {
		const script = document.createElement("script")
		script.src = widgetUrl("widget-chat.js")
		script.async = true
		script.addEventListener("load", () => {
			if (globals.TalqoWidgetChat) resolve(globals.TalqoWidgetChat)
			else reject(new Error("The chat bundle did not initialize"))
		})
		script.addEventListener("error", () => reject(new Error(`Failed to load ${script.src}`)))
		document.head.append(script)
	})
}

type Session = { module: WidgetChatModule; client: ChatClient; target: HTMLElement }

/**
 * Opens the embed's own widget, talking to the agent over operator routes instead of an embed token.
 * Key it by agent so moving to another agent ends this one's chat.
 */
export function TestChatButton({ agentId, title }: { agentId: string; title: string }) {
	const { t } = useTranslation()
	const [status, setStatus] = useState<"idle" | "loading" | "open" | "failed">("idle")
	const session = useRef<Session>(undefined)
	const mounted = useRef(false)

	// Mounted for the whole agent page, so switching tabs never drops a reply in progress.
	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			const current = session.current
			session.current = undefined
			current?.module.unmount()
			current?.client.dispose()
			current?.target.remove()
		}
	}, [])

	async function open() {
		setStatus("loading")
		try {
			const module = await loadWidgetChat()
			// The operator may leave the agent while the bundle loads.
			if (!mounted.current) return
			const client = createChatClient({ apiUrl: window.location.origin, transport: createTestChatTransport(agentId) })
			const target = document.createElement("div")
			document.body.append(target)
			session.current = { module, client, target }
			module.mount(target, { mode: "connected", client, appearance: DEFAULT_WIDGET_APPEARANCE, title })
			setStatus("open")
		} catch {
			setStatus("failed")
		}
	}

	if (status === "open") return null
	return (
		<div className="flex flex-col items-end gap-1">
			<Button variant="outline" onClick={() => void open()} disabled={status === "loading"}>
				<MessageSquare className="size-4" />
				{t("testChat.open")}
			</Button>
			{status === "failed" && (
				<p role="alert" className="text-destructive text-sm">
					{t("testChat.loadFailed")}
				</p>
			)}
		</div>
	)
}
