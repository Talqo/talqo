import { useRouter } from "@tanstack/react-router"
import { useCallback, useEffect, useRef, useState } from "react"

export function useMobileNavigation() {
	const router = useRouter()
	const [open, setOpen] = useState(false)
	const toggleRef = useRef<HTMLButtonElement>(null)
	const panelRef = useRef<HTMLDivElement>(null)
	const close = () => setOpen(false)
	const toggleOpen = () => setOpen((value) => !value)
	const closeAndRestoreFocus = useCallback(() => {
		setOpen(false)
		toggleRef.current?.focus()
	}, [])

	useEffect(() => router.subscribe("onBeforeNavigate", () => setOpen(false)), [router])

	useEffect(() => {
		if (!open) return undefined
		// Links arrive asynchronously; focus the first one when it appears, never the footer controls.
		let focused = false
		const focusFirstLink = () => {
			if (focused) return
			const active = document.activeElement
			if (active && active !== panelRef.current && panelRef.current?.contains(active)) {
				focused = true
				return
			}
			const link = panelRef.current?.querySelector<HTMLElement>("nav a")
			if (!link) return
			focused = true
			link.focus()
		}
		focusFirstLink()
		const observer = new MutationObserver(focusFirstLink)
		if (panelRef.current) observer.observe(panelRef.current, { childList: true, subtree: true })

		function onKeyDown(event: KeyboardEvent) {
			if (event.key !== "Escape") return
			event.stopPropagation()
			closeAndRestoreFocus()
		}
		function onPointerDown(event: PointerEvent) {
			const target = event.target
			if (!(target instanceof Node)) return
			if (panelRef.current?.contains(target) || toggleRef.current?.contains(target)) return
			closeAndRestoreFocus()
		}
		document.addEventListener("keydown", onKeyDown)
		document.addEventListener("pointerdown", onPointerDown)
		return () => {
			observer.disconnect()
			document.removeEventListener("keydown", onKeyDown)
			document.removeEventListener("pointerdown", onPointerDown)
		}
	}, [open, closeAndRestoreFocus])

	return { open, toggleOpen, toggleRef, panelRef, close, closeAndRestoreFocus }
}
