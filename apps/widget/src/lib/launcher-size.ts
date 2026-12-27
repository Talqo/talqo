import type { WidgetLauncherSize } from "@talqo/shared/widget-appearance"

const PAGE_MARGIN_PX = 16
const LAUNCHER_GAP_PX = 12
const TOP_CLEARANCE_PX = 16

// Diameters follow one shipped FAB scale (UiFab xs/sm/md at 36/44/56px), so the steps stay visible
// in the preview. Medium is the default at 44px, the WCAG 2.5.5 enhanced target size.
// Px, not rem: Shoptet sets a 10px root font size, which would shrink rem sizes to 62.5%.
const LAUNCHER_SIZES: Record<WidgetLauncherSize, { diameterPx: number; markDiameterPx: number }> = {
	small: { diameterPx: 36, markDiameterPx: 20 },
	medium: { diameterPx: 44, markDiameterPx: 24 },
	large: { diameterPx: 56, markDiameterPx: 32 },
}

type LauncherSizeDimensions = {
	size: string
	markSize: string
	panelBottom: string
	panelClearance: string
	resizeHeightMargin: number
}

export function launcherSizeDimensions(launcherSize: WidgetLauncherSize): LauncherSizeDimensions {
	const { diameterPx, markDiameterPx } = LAUNCHER_SIZES[launcherSize]
	const panelBottomPx = diameterPx + PAGE_MARGIN_PX + LAUNCHER_GAP_PX
	const panelClearancePx = panelBottomPx + TOP_CLEARANCE_PX
	return {
		size: `${diameterPx}px`,
		markSize: `${markDiameterPx}px`,
		panelBottom: `${panelBottomPx}px`,
		panelClearance: `${panelClearancePx}px`,
		resizeHeightMargin: panelClearancePx,
	}
}
