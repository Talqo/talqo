import type { WidgetPosition } from "@talqo/shared/widget-appearance"
import type { PointerEvent as ReactPointerEvent, RefObject } from "react"

import { useEffect, useState } from "react"

const MIN_WIDTH = 280
const MIN_HEIGHT = 320
const RESIZE_MARGIN = 32
const EXPANDED_WIDTH = 448
const EXPANDED_HEIGHT = 560

type PanelSize = { width: number; height: number }

function readPanelSize(key: string | undefined): PanelSize | null {
	if (!key) return null
	try {
		const [width, height] = (sessionStorage.getItem(key) ?? "").split(",")
		const size = { width: Number(width), height: Number(height) }
		if (Number.isFinite(size.width) && Number.isFinite(size.height)) return size
	} catch {
		// Storage is optional; the resize controls still work without it.
	}
	return null
}

function savePanelSize(key: string, size: PanelSize | null): void {
	try {
		if (size) sessionStorage.setItem(key, `${size.width},${size.height}`)
		else sessionStorage.removeItem(key)
	} catch {
		// Keep the in-memory size when tab storage is blocked.
	}
}

function clampPanelSize(width: number, height: number, heightMargin: number): PanelSize {
	return {
		width: Math.round(Math.min(Math.max(width, MIN_WIDTH), Math.max(MIN_WIDTH, window.innerWidth - RESIZE_MARGIN))),
		height: Math.round(Math.min(Math.max(height, MIN_HEIGHT), Math.max(MIN_HEIGHT, window.innerHeight - heightMargin))),
	}
}

export function useResizablePanel(
	position: WidgetPosition | undefined,
	panelRef: RefObject<HTMLElement | null>,
	heightMargin: number,
	openStateKey?: string,
) {
	const sizeKey = openStateKey && `${openStateKey}:size`
	const [preferredSize, setSize] = useState(() => readPanelSize(sizeKey))
	const [resizable, setResizable] = useState(
		() => typeof window !== "undefined" && window.matchMedia("(min-width: 640px) and (pointer: fine)").matches,
	)
	const [resizing, setResizing] = useState(false)

	useEffect(() => {
		const query = window.matchMedia("(min-width: 640px) and (pointer: fine)")
		const onChange = (event: MediaQueryListEvent) => {
			setResizable(event.matches)
		}
		query.addEventListener("change", onChange)
		return () => query.removeEventListener("change", onChange)
	}, [])

	useEffect(() => {
		if (sizeKey && !resizing) savePanelSize(sizeKey, preferredSize)
	}, [sizeKey, preferredSize, resizing])

	const size =
		resizable && preferredSize ? clampPanelSize(preferredSize.width, preferredSize.height, heightMargin) : null

	function toggleExpanded() {
		setSize((current) => (current ? null : clampPanelSize(EXPANDED_WIDTH, EXPANDED_HEIGHT, heightMargin)))
	}

	function resizeBy(widthDelta: number, heightDelta: number) {
		const rect = panelRef.current?.getBoundingClientRect()
		if (!rect) return
		setSize((current) => {
			const base = current ? clampPanelSize(current.width, current.height, heightMargin) : rect
			return clampPanelSize(base.width + widthDelta, base.height + heightDelta, heightMargin)
		})
	}

	function startResize(event: ReactPointerEvent<HTMLElement>) {
		if (event.pointerType === "touch" || !panelRef.current) return
		event.preventDefault()
		setResizing(true)
		const anchor = panelRef.current.getBoundingClientRect()
		const side = position === "bottom-left" ? "left" : "right"
		const anchorX = side === "right" ? anchor.right : anchor.left
		const anchorBottom = anchor.bottom
		const pointerId = event.pointerId

		function handleMove(moveEvent: PointerEvent) {
			if (moveEvent.pointerId !== pointerId) return
			const rawWidth = side === "right" ? anchorX - moveEvent.clientX : moveEvent.clientX - anchorX
			setSize(clampPanelSize(rawWidth, anchorBottom - moveEvent.clientY, heightMargin))
		}

		function handleEnd(endEvent: PointerEvent) {
			if (endEvent.pointerId !== pointerId) return
			setResizing(false)
			window.removeEventListener("pointermove", handleMove)
			window.removeEventListener("pointerup", handleEnd)
			window.removeEventListener("pointercancel", handleEnd)
		}

		window.addEventListener("pointermove", handleMove)
		window.addEventListener("pointerup", handleEnd)
		window.addEventListener("pointercancel", handleEnd)
	}

	return { size, resizable, startResize, resizeBy, toggleExpanded, resizing }
}
