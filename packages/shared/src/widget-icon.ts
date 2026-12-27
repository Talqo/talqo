const BYTES_PER_KB = 1024
export const WIDGET_ICON_MAX_KB = 64
export const WIDGET_ICON_MAX_BYTES = WIDGET_ICON_MAX_KB * BYTES_PER_KB

// Comments, processing instructions and whitespace may surround the root element.
const MISC = String.raw`(?:﻿|\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*`
const SVG_DOCUMENT = new RegExp(String.raw`^${MISC}<svg[\s/>][\s\S]*(?:/>|</svg>)${MISC}$`)
const DTD = /<!DOCTYPE|<!ENTITY/i

/** A shape check, not a safety boundary: icons only ever render through `svgDataUrl`. */
export function isSvgDocument(markup: string): boolean {
	return SVG_DOCUMENT.test(markup) && !DTD.test(markup)
}

/** Icons reach the page only as an image source, never as inline markup, so their scripts cannot run. */
export function svgDataUrl(markup: string): string {
	return `data:image/svg+xml,${encodeURIComponent(markup)}`
}
