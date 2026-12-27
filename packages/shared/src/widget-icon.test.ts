import { describe, expect, test } from "bun:test"

import { isSvgDocument, svgDataUrl } from "./widget-icon"

describe("isSvgDocument", () => {
	test.each([
		'<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
		'<?xml version="1.0"?>\n<!-- logo -->\n<svg viewBox="0 0 1 1"></svg>\n',
		'<svg viewBox="0 0 1 1"></svg><!-- trailing comment -->',
		'<svg xmlns="http://www.w3.org/2000/svg"/>',
		'\uFEFF<?xml version="1.0"?><svg viewBox="0 0 1 1"></svg>',
	])("accepts %p", (markup) => {
		expect(isSvgDocument(markup)).toBe(true)
	})

	test.each([
		"",
		"<html><svg></svg></html>",
		"<svgx></svgx>",
		'<!DOCTYPE svg [<!ENTITY a "a">]><svg></svg>',
		"not an image",
		"<!-- unterminated <svg></svg>",
	])("rejects %p", (markup) => {
		expect(isSvgDocument(markup)).toBe(false)
	})

	// The previous all-regex check backtracked exponentially on the first and quadratically on the second.
	test.each([
		["leading whitespace", " ".repeat(65_000) + "x"],
		["trailing comments that each contain a root end", "<svg/>" + "<!-- /> <!---->".repeat(4_000) + "x"],
	])("rejects hostile %s in linear time", (_, markup) => {
		const started = performance.now()
		expect(isSvgDocument(markup)).toBe(false)
		expect(performance.now() - started).toBeLessThan(1_000)
	})
})

test("svgDataUrl encodes markup for an image source", () => {
	expect(svgDataUrl('<svg a="#"/>')).toBe("data:image/svg+xml,%3Csvg%20a%3D%22%23%22%2F%3E")
})
