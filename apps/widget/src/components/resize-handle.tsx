import type { WidgetPosition } from "@talqo/shared/widget-appearance"
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react"

import ResizeCornerIcon from "@/assets/icons/resize-corner.svg?react"
import { cn } from "@talqo/ui/lib/utils"
import { useTranslation } from "react-i18next"

const RESIZE_STEP_PX = 24

type ResizeHandleProps = {
	position: WidgetPosition
	onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
	onResizeBy: (widthDelta: number, heightDelta: number) => void
	onToggleExpanded: () => void
}

export function ResizeHandle({ position, onPointerDown, onResizeBy, onToggleExpanded }: ResizeHandleProps) {
	const { t } = useTranslation()
	const isLeftPanel = position === "bottom-left"

	function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
		const horizontalStep = isLeftPanel ? RESIZE_STEP_PX : -RESIZE_STEP_PX
		let widthDelta = 0
		let heightDelta = 0
		if (event.key === "ArrowLeft") {
			widthDelta = -horizontalStep
		} else if (event.key === "ArrowRight") {
			widthDelta = horizontalStep
		} else if (event.key === "ArrowUp") {
			heightDelta = RESIZE_STEP_PX
		} else if (event.key === "ArrowDown") {
			heightDelta = -RESIZE_STEP_PX
		} else {
			return
		}
		event.preventDefault()
		onResizeBy(widthDelta, heightDelta)
	}

	return (
		<button
			type="button"
			data-testid="resize-corner"
			aria-label={t("resizeChat")}
			aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
			onPointerDown={onPointerDown}
			onKeyDown={handleKeyDown}
			onClick={(event) => {
				if (event.detail === 0) onToggleExpanded()
			}}
			className={cn(
				"tw:absolute tw:z-10 tw:size-6 tw:rounded-control tw:opacity-0 tw:group-hover:opacity-100 tw:focus-visible:opacity-100 tw:active:opacity-100 tw:focus-visible:ring-2 tw:focus-visible:ring-ring/50 tw:focus-visible:outline-none",
				isLeftPanel
					? "tw:-top-1.5 tw:-right-1.5 tw:cursor-nesw-resize!"
					: "tw:-top-1.5 tw:-left-1.5 tw:cursor-nwse-resize!",
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					"tw:pointer-events-none tw:absolute tw:size-8 tw:text-primary-foreground",
					isLeftPanel ? "tw:-top-1.5 tw:-right-1.5 tw:-scale-x-100" : "tw:-top-1.5 tw:-left-1.5",
				)}
			>
				<ResizeCornerIcon className="tw:size-full" />
			</span>
		</button>
	)
}
