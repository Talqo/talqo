const BYTES_PER_KB = 1024
/** Shared by the API reject and the dashboard pre-check so both name the same limit. */
export const WIDGET_ICON_MAX_KB = 64
export const WIDGET_ICON_MAX_BYTES = WIDGET_ICON_MAX_KB * BYTES_PER_KB

// Comments, processing instructions and whitespace may surround the root element.
const MISC = String.raw`(?:﻿|\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*`
const SVG_DOCUMENT = new RegExp(String.raw`^${MISC}<svg[\s/>][\s\S]*(?:/>|</svg>)${MISC}$`)
// Entities only expand in a DTD; rejecting one rules out entity-expansion tricks.
const DTD = /<!DOCTYPE|<!ENTITY/i

/**
 * A cheap shape check, not a parser and not a safety boundary: icons are only ever rendered through
 * `<img>`, where SVG cannot run script. Markup that slips through and fails to decode shows the default mark.
 */
export function isSvgDocument(markup: string): boolean {
	return SVG_DOCUMENT.test(markup) && !DTD.test(markup)
}

/** The only way an icon reaches the page: as an `<img>` or CSS image source, never as inline markup. */
export function svgDataUrl(markup: string): string {
	return `data:image/svg+xml,${encodeURIComponent(markup)}`
}
