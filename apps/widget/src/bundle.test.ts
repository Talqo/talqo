import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { readFileSync } from "node:fs"

await import("./test-setup")

// The bundle mounts a React root with document-level listeners; leave the next
// test file a clean document.
function detach(): void {
	;(window as { TalqoWidget?: { unmount: () => void } }).TalqoWidget?.unmount()
	document.querySelector("#talqo-widget")?.remove()
	for (const style of document.querySelectorAll("style")) style.remove()
}

describe("built embed bundle", () => {
	beforeEach(detach)
	afterEach(detach)
	test("boots and auto-mounts", () => {
		const code = readFileSync(new URL("../dist/widget.js", import.meta.url), "utf8")

		const run = new Function(code) as unknown as () => unknown
		expect(() => {
			run()
		}).not.toThrow()

		const globalScope = window as { TalqoWidget?: { mount: unknown; unmount: unknown } }
		expect(typeof globalScope.TalqoWidget).toBe("object")
		expect(document.querySelector("#talqo-widget")).not.toBeNull()
	})

	test("ships the deferred chat bundle", () => {
		const code = readFileSync(new URL("../dist/widget-chat.js", import.meta.url), "utf8")

		const run = new Function(code) as unknown as () => unknown
		expect(() => {
			run()
		}).not.toThrow()

		const chat = window as { TalqoWidgetChat?: { mount?: unknown; unmount?: unknown } }
		expect(typeof chat.TalqoWidgetChat?.mount).toBe("function")
		expect(typeof chat.TalqoWidgetChat?.unmount).toBe("function")
	})

	test("makes no network request when the page carries no embed snippet", () => {
		const code = readFileSync(new URL("../dist/widget.js", import.meta.url), "utf8")
		using fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"))

		const run = new Function(code) as unknown as () => unknown
		run()

		expect(fetchSpy).not.toHaveBeenCalled()
	})

	test("ships px dimensions so a host root font-size cannot shrink the widget", () => {
		const chat = readFileSync(new URL("../dist/widget-chat.js", import.meta.url), "utf8")
		// Panel size (w-80/h-96), text sizes, and the sm breakpoint derive from these values.
		expect(chat).toContain("--tw-spacing:4px")
		expect(chat).toContain("--tw-text-xs:12px")
		expect(chat).toContain("--tw-text-sm:14px")
		expect(chat).toMatch(/width\s*>=\s*640px/)
		for (const file of ["widget.js", "widget-chat.js"]) {
			const code = readFileSync(new URL(`../dist/${file}`, import.meta.url), "utf8")
			expect(code).not.toMatch(/[0-9.]+rem\b/)
		}
	})

	test("ships a preview page backed by the production bundle", () => {
		const html = readFileSync(new URL("../dist/preview.html", import.meta.url), "utf8")

		expect(html).toContain('src="./widget.js"')
		expect(html).toContain("data-talqo-preview")
		expect(html).not.toContain('href="./widget.css"')
		expect(html).not.toContain("/src/")
	})

	test("preserves an explicit mount made before the document is parsed", () => {
		const code = readFileSync(new URL("../dist/widget.js", import.meta.url), "utf8")

		const hadOwnReadyState = Object.hasOwn(document, "readyState")
		const ownReadyState = Object.getOwnPropertyDescriptor(document, "readyState")
		Object.defineProperty(document, "readyState", { value: "loading", configurable: true })
		try {
			const run = new Function(code) as unknown as () => unknown
			run()
			expect(document.querySelector("#talqo-widget")).toBeNull()
			const customTarget = document.createElement("div")
			const host = window as { TalqoWidget?: { mount(target: HTMLElement): void } }
			if (!host.TalqoWidget) throw new Error("Widget bundle did not register mount")
			host.TalqoWidget.mount(customTarget)

			document.dispatchEvent(new Event("DOMContentLoaded"))
			expect(document.querySelector("#talqo-widget") === null).toBe(true)
		} finally {
			if (hadOwnReadyState && ownReadyState) Object.defineProperty(document, "readyState", ownReadyState)
			else Reflect.deleteProperty(document, "readyState")
		}
	})
})
