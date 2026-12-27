const BYTES_PER_KB = 1024
export const WIDGET_ICON_MAX_KB = 64
export const WIDGET_ICON_MAX_BYTES = WIDGET_ICON_MAX_KB * BYTES_PER_KB

const SVG_ROOT = /^<svg[\s/>][\s\S]*(?:\/>|<\/svg>)$/
const DTD = /<!DOCTYPE|<!ENTITY/i
const SPACE = /\s/
// Comments and processing instructions may surround the root element, as may whitespace (`\s` covers the BOM).
// They are skipped by scanning, not by a regex: one backtracks exponentially or quadratically on hostile input.
const MISC: ReadonlyArray<readonly [open: string, close: string]> = [
	["<!--", "-->"],
	["<?", "?>"],
]

function skipLeadingMisc(markup: string): number {
	let at = 0
	while (at < markup.length) {
		if (SPACE.test(markup.charAt(at))) {
			at++
			continue
		}
		const pair = MISC.find(([open]) => markup.startsWith(open, at))
		if (!pair) return at
		const close = markup.indexOf(pair[1], at + pair[0].length)
		if (close < 0) return at
		at = close + pair[1].length
	}
	return at
}

function skipTrailingMisc(markup: string): number {
	let at = markup.length
	while (at > 0) {
		if (SPACE.test(markup.charAt(at - 1))) {
			at--
			continue
		}
		const pair = MISC.find(([, close]) => markup.endsWith(close, at))
		if (!pair) return at
		const searchFrom = at - pair[1].length - pair[0].length
		const open = searchFrom < 0 ? -1 : markup.lastIndexOf(pair[0], searchFrom)
		if (open < 0) return at
		at = open
	}
	return at
}

/** A shape check, not a safety boundary: icons only ever render through `svgDataUrl`. */
export function isSvgDocument(markup: string): boolean {
	return SVG_ROOT.test(markup.slice(skipLeadingMisc(markup), skipTrailingMisc(markup))) && !DTD.test(markup)
}

/** Icons reach the page only as an image source, never as inline markup, so their scripts cannot run. */
export function svgDataUrl(markup: string): string {
	return `data:image/svg+xml,${encodeURIComponent(markup)}`
}
