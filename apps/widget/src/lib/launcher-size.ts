import type { WidgetLauncherSize } from "@talqo/shared/widget-appearance"

const PAGE_MARGIN_REM = 1
const LAUNCHER_GAP_REM = 0.75
const TOP_CLEARANCE_REM = 1
const PX_PER_REM = 16

// Diameters follow one shipped FAB scale (UiFab xs/sm/md at 36/44/56px), so the steps stay visible
// in the preview. Medium is the default at 44px, the WCAG 2.5.5 enhanced target size.
const LAUNCHER_SIZES: Record<WidgetLauncherSize, { diameterRem: number; markDiameterRem: number }> = {
	small: { diameterRem: 2.25, markDiameterRem: 1.25 },
	medium: { diameterRem: 2.75, markDiameterRem: 1.5 },
	large: { diameterRem: 3.5, markDiameterRem: 2 },
}

type LauncherSizeDimensions = {
	size: string
	markSize: string
	panelBottom: string
	panelClearance: string
	resizeHeightMargin: number
}

export function launcherSizeDimensions(launcherSize: WidgetLauncherSize): LauncherSizeDimensions {
	const { diameterRem, markDiameterRem } = LAUNCHER_SIZES[launcherSize]
	const panelBottomRem = diameterRem + PAGE_MARGIN_REM + LAUNCHER_GAP_REM
	const panelClearanceRem = panelBottomRem + TOP_CLEARANCE_REM
	return {
		size: `${diameterRem}rem`,
		markSize: `${markDiameterRem}rem`,
		panelBottom: `${panelBottomRem}rem`,
		panelClearance: `${panelClearanceRem}rem`,
		resizeHeightMargin: panelClearanceRem * PX_PER_REM,
	}
}
