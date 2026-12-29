import type { Plugin } from "vite"

import { type AtRule, parse, type Root } from "postcss"

import { isScopedSelector, WIDGET_SCOPE } from "./src/lib/css-scope.ts"

const MAX_LEAKED_SELECTORS = 5

const SCOPED_SELECTORS: Record<string, string> = {
	":root": WIDGET_SCOPE,
	":host": WIDGET_SCOPE,
	"*": `${WIDGET_SCOPE} *`,
	"::before": `${WIDGET_SCOPE} *::before`,
	":before": `${WIDGET_SCOPE} *::before`,
	"::after": `${WIDGET_SCOPE} *::after`,
	":after": `${WIDGET_SCOPE} *::after`,
	"::backdrop": `${WIDGET_SCOPE} ::backdrop`,
}

function scopeSelector(selector: string): string {
	return SCOPED_SELECTORS[selector] ?? selector
}

function scopeWidgetCss(css: string): string {
	const root = parse(css)

	root.walkAtRules("layer", (atRule) => {
		if (atRule.params === "base") {
			atRule.remove()
			return
		}
		atRule.replaceWith(...(atRule.nodes ?? []))
	})
	root.walkAtRules("property", (atRule) => {
		atRule.remove()
	})

	root.walkAtRules("supports", (atRule) => {
		if (atRule.params.includes("-webkit-hyphens")) {
			atRule.replaceWith(...(atRule.nodes ?? []))
		}
	})

	root.walkRules((rule) => {
		rule.selectors = rule.selectors.map(scopeSelector)
	})

	assertNoGlobalRules(root)
	return root.toString()
}

function assertNoGlobalRules(root: Root): void {
	const leaked: Array<string> = []
	root.walkAtRules("font-face", () => {
		leaked.push("@font-face")
	})
	root.walkAtRules("property", (atRule) => {
		leaked.push(`@property ${atRule.params}`)
	})
	root.walkRules((rule) => {
		const { parent } = rule
		if (parent?.type === "atrule" && (parent as AtRule).name === "keyframes") {
			return
		}
		for (const selector of rule.selectors) {
			if (!isScopedSelector(selector)) {
				leaked.push(selector)
			}
		}
	})
	if (leaked.length > 0) {
		throw new Error(`widgetCss: global CSS survived scoping: ${leaked.slice(0, MAX_LEAKED_SELECTORS).join(", ")}`)
	}
}

const WIDGET_SOURCE = `${import.meta.dirname}/src/`

/**
 * Leaving our CSS unlayered keeps a host's `@layer base` preflight from outranking it. Dev scopes
 * too, so the dashboard test chat, which loads the chat from the dev server, matches the build.
 */
export function widgetCssPlugin(): Array<Plugin> {
	return [
		{
			name: "talqo-widget-css",
			apply: "build",
			enforce: "post",
			// Tailwind expands CSS after transform hooks in a build, so scope the emitted asset.
			generateBundle(_options, bundle) {
				for (const asset of Object.values(bundle)) {
					if (asset.type === "asset" && asset.fileName.endsWith(".css")) {
						asset.source = scopeWidgetCss(String(asset.source))
					}
				}
			},
		},
		{
			name: "talqo-widget-css:serve",
			apply: "serve",
			// Runs after Vite compiles the CSS Tailwind expanded and before it becomes a JS module.
			// `?inline` styles, such as the SDK page tool's, target the host page and stay unscoped.
			transform(code, id) {
				if (id.startsWith(WIDGET_SOURCE) && id.endsWith(".css")) return scopeWidgetCss(code)
				return undefined
			},
		},
	]
}
