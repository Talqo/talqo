import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib"

import { createStaticResponder, resolveStaticDirs } from "./static.ts"

const ORIGIN = "http://app.example.com"
const APP_HTML = "<html>app</html>"
const APP_JS = "console.log(1)"
const WIDGET_JS = "console.log(2)"
const WIDGET_CHAT_JS = "console.log(3)"
const PREVIEW_HTML = "<html>preview</html>"

const tempRoots: Array<string> = []

function fixtureDirs() {
	const root = mkdtempSync(join(tmpdir(), "talqo-static-"))
	tempRoots.push(root)
	const webDist = join(root, "web")
	const widgetDist = join(root, "widget")
	mkdirSync(join(webDist, "assets"), { recursive: true })
	mkdirSync(widgetDist, { recursive: true })
	writeFileSync(join(root, "secret.txt"), "secret")
	writeFileSync(join(webDist, "index.html"), APP_HTML)
	writeFileSync(join(webDist, "assets", "app-abc123.js"), APP_JS)
	writeFileSync(join(widgetDist, "widget.js"), WIDGET_JS)
	writeFileSync(join(widgetDist, "widget-chat.js"), WIDGET_CHAT_JS)
	writeFileSync(join(widgetDist, "preview.html"), PREVIEW_HTML)
	return { webDist, widgetDist }
}

function compressedFixtureDirs() {
	const dirs = fixtureDirs()
	const files: Array<[string, string]> = [
		[join(dirs.webDist, "index.html"), APP_HTML],
		[join(dirs.webDist, "assets", "app-abc123.js"), APP_JS],
		[join(dirs.widgetDist, "widget.js"), WIDGET_JS],
		[join(dirs.widgetDist, "widget-chat.js"), WIDGET_CHAT_JS],
		[join(dirs.widgetDist, "preview.html"), PREVIEW_HTML],
	]
	for (const [file, content] of files) {
		writeFileSync(`${file}.br`, brotliCompressSync(content))
		writeFileSync(`${file}.gz`, gzipSync(content))
	}
	return dirs
}

function request(path: string, method = "GET", headers?: Record<string, string>): Request {
	return new Request(`${ORIGIN}${path}`, { method, headers })
}

async function bodyText(response: Response): Promise<string> {
	const bytes = new Uint8Array(await response.arrayBuffer())
	const encoding = response.headers.get("Content-Encoding")
	if (encoding === "br") {
		return new TextDecoder().decode(brotliDecompressSync(bytes))
	}
	if (encoding === "gzip") {
		return new TextDecoder().decode(gunzipSync(bytes))
	}
	return new TextDecoder().decode(bytes)
}

describe("resolveStaticDirs", () => {
	it("stays off unless explicitly enabled", () => {
		expect(resolveStaticDirs({})).toEqual({})
		expect(resolveStaticDirs({ TALQO_SERVE_STATIC: "false" })).toEqual({})
	})

	it("maps explicit dirs when enabled", () => {
		expect(resolveStaticDirs({ TALQO_SERVE_STATIC: "true", TALQO_WEB_DIST: "/a", TALQO_WIDGET_DIST: "/b" })).toEqual({
			webDist: "/a",
			widgetDist: "/b",
		})
		expect(resolveStaticDirs({ TALQO_SERVE_STATIC: "true" })).toEqual({})
	})

	it("ignores configured dirs while serving is off", () => {
		expect(resolveStaticDirs({ TALQO_WEB_DIST: "/a", TALQO_WIDGET_DIST: "/b" })).toEqual({})
	})
})

describe("createStaticResponder", () => {
	afterEach(() => {
		for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true })
	})

	it("serves the widget bundle and caches only versioned URLs immutably", async () => {
		const serve = createStaticResponder(fixtureDirs())

		const unversioned = await serve(request("/widget.js"))
		expect(unversioned?.status).toBe(200)
		expect(unversioned?.headers.get("Content-Type")).toContain("javascript")
		expect(unversioned?.headers.get("Cache-Control")).toBe("no-cache")
		expect(await unversioned?.text()).toContain("console.log(2)")

		const unversionedChat = await serve(request("/widget-chat.js"))
		expect(unversionedChat?.headers.get("Cache-Control")).toBe("no-cache")

		const versioned = await serve(request("/widget.js?v=42"))
		expect(versioned?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable")

		const chat = await serve(request("/widget-chat.js?v=42"))
		expect(chat?.status).toBe(200)
		expect(chat?.headers.get("Content-Type")).toContain("javascript")
		expect(chat?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable")
		expect(await chat?.text()).toContain("console.log(3)")

		const preview = await serve(request("/preview.html"))
		expect(preview?.status).toBe(200)
		expect(preview?.headers.get("Content-Type")).toContain("text/html")
		expect(preview?.headers.get("Cache-Control")).toBe("no-cache")
	})

	it("serves hashed web assets but never escapes the assets dir", async () => {
		const serve = createStaticResponder(fixtureDirs())

		const asset = await serve(request("/assets/app-abc123.js"))
		expect(asset?.status).toBe(200)
		expect(asset?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable")

		expect(await serve(request("/assets/missing.js"))).toBeNull()
		// Dot segments normalize before serving, so an escape attempt can at
		// worst reach the public dashboard, never the file outside the dist.
		const escape = await serve(request("/assets/../secret.txt"))
		expect(await escape?.text()).not.toContain("secret")
	})

	it("falls back to the dashboard for app routes and leaves the rest alone", async () => {
		const serve = createStaticResponder(fixtureDirs())

		const fallback = await serve(request("/dashboard/embeds/123"))
		expect(fallback?.status).toBe(200)
		expect(fallback?.headers.get("Content-Type")).toContain("text/html")
		expect(fallback?.headers.get("Cache-Control")).toBe("no-cache")
		expect(await fallback?.text()).toContain("<html>app</html>")

		expect(await serve(request("/api/missing"))).toBeNull()
		expect(await serve(request("/health"))).toBeNull()
		expect(await serve(request("/widget.js", "POST"))).toBeNull()
	})

	it("answers nothing for missing widget files", async () => {
		const { webDist } = fixtureDirs()
		const serve = createStaticResponder({ webDist })

		expect(await serve(request("/widget.js"))).toBeNull()
	})

	it("answers nothing when the dists hold no built files", async () => {
		const root = mkdtempSync(join(tmpdir(), "talqo-static-empty-"))
		tempRoots.push(root)
		const serve = createStaticResponder({ webDist: join(root, "web"), widgetDist: join(root, "widget") })

		expect(await serve(request("/widget.js"))).toBeNull()
		expect(await serve(request("/dashboard"))).toBeNull()
	})

	it("serves HEAD requests but refuses other methods", async () => {
		const serve = createStaticResponder(fixtureDirs())

		const head = await serve(request("/assets/app-abc123.js", "HEAD"))
		expect(head?.status).toBe(200)
		expect(await serve(request("/assets/app-abc123.js", "PUT"))).toBeNull()
	})

	it("rejects asset paths with an empty segment", async () => {
		const serve = createStaticResponder(fixtureDirs())

		expect(await serve(request("/assets//app-abc123.js"))).toBeNull()
	})

	it("answers nothing for assets when no web dist is configured", async () => {
		const { widgetDist } = fixtureDirs()
		const serve = createStaticResponder({ widgetDist })

		expect(await serve(request("/assets/app-abc123.js"))).toBeNull()
		expect((await serve(request("/widget.js")))?.status).toBe(200)
	})

	it("serves precompressed variants with original MIME and caching headers", async () => {
		const serve = createStaticResponder(compressedFixtureDirs())

		const br = await serve(request("/widget.js?v=42", "GET", { "Accept-Encoding": "gzip, deflate, br" }))
		expect(br?.status).toBe(200)
		expect(br?.headers.get("Content-Encoding")).toBe("br")
		expect(br?.headers.get("Content-Type")).toContain("javascript")
		expect(br?.headers.get("Vary")).toBe("Accept-Encoding")
		expect(br?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable")
		expect(br ? await bodyText(br) : null).toBe(WIDGET_JS)

		const gzip = await serve(request("/assets/app-abc123.js", "GET", { "Accept-Encoding": "gzip" }))
		expect(gzip?.status).toBe(200)
		expect(gzip?.headers.get("Content-Encoding")).toBe("gzip")
		expect(gzip?.headers.get("Content-Type")).toContain("javascript")
		expect(gzip?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable")
		expect(gzip ? await bodyText(gzip) : null).toBe(APP_JS)

		const preview = await serve(request("/preview.html", "GET", { "Accept-Encoding": "br" }))
		expect(preview?.status).toBe(200)
		expect(preview?.headers.get("Content-Encoding")).toBe("br")
		expect(preview?.headers.get("Content-Type")).toContain("text/html")
		expect(preview?.headers.get("Cache-Control")).toBe("no-cache")
		expect(preview ? await bodyText(preview) : null).toBe(PREVIEW_HTML)
	})

	it("negotiates encodings by quality, wildcard, and identity rules", async () => {
		const serve = createStaticResponder(compressedFixtureDirs())
		const cases: Array<{ accept: string; encoding: string | null }> = [
			{ accept: "gzip, deflate, br", encoding: "br" },
			{ accept: "gzip", encoding: "gzip" },
			{ accept: "GZIP", encoding: "gzip" },
			{ accept: "br;q=0.4, gzip;q=0.9", encoding: "gzip" },
			{ accept: "br;q=0, gzip;q=0.5", encoding: "gzip" },
			{ accept: "*", encoding: "br" },
			{ accept: "gzip;q=0.5, *;q=0.8", encoding: "br" },
			{ accept: "*;q=0, gzip;q=1", encoding: "gzip" },
			{ accept: "identity;q=0, *", encoding: "br" },
			{ accept: "identity;q=0, gzip", encoding: "gzip" },
			{ accept: "br;q=0.5, identity;q=1", encoding: null },
			{ accept: "identity;q=0.5, br;q=0.5", encoding: "br" },
			{ accept: "", encoding: null },
			{ accept: "deflate", encoding: null },
			{ accept: "br;q=0, gzip;q=0", encoding: null },
			{ accept: "gzip;q=invalid", encoding: null },
		]
		for (const { accept, encoding } of cases) {
			const response = await serve(request("/widget.js", "GET", { "Accept-Encoding": accept }))
			expect(response?.status).toBe(200)
			expect(response?.headers.get("Content-Encoding")).toBe(encoding)
			expect(response?.headers.get("Vary")).toBe("Accept-Encoding")
			expect(response ? await bodyText(response) : null).toBe(WIDGET_JS)
		}
	})

	it("falls back when a preferred compressed variant is missing", async () => {
		const dirs = compressedFixtureDirs()
		rmSync(join(dirs.widgetDist, "widget.js.br"))
		const serve = createStaticResponder(dirs)

		const gzipFallback = await serve(request("/widget.js", "GET", { "Accept-Encoding": "br, gzip" }))
		expect(gzipFallback?.status).toBe(200)
		expect(gzipFallback?.headers.get("Content-Encoding")).toBe("gzip")
		expect(gzipFallback ? await bodyText(gzipFallback) : null).toBe(WIDGET_JS)

		const uncompressed = createStaticResponder(fixtureDirs())
		const identityFallback = await uncompressed(request("/widget.js", "GET", { "Accept-Encoding": "br, gzip" }))
		expect(identityFallback?.status).toBe(200)
		expect(identityFallback?.headers.get("Content-Encoding")).toBeNull()
		expect(identityFallback ? await bodyText(identityFallback) : null).toBe(WIDGET_JS)
	})

	it("preserves HEAD and byte ranges for the selected representation", async () => {
		const serve = createStaticResponder(compressedFixtureDirs())
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: async (incoming) => (await serve(incoming)) ?? new Response(null, { status: 404 }),
		})
		try {
			const head = await fetch(new URL("/widget.js", server.url), {
				method: "HEAD",
				headers: { "Accept-Encoding": "gzip" },
			})
			expect(head.status).toBe(200)
			expect(head.headers.get("Content-Encoding")).toBe("gzip")
			expect(await head.text()).toBe("")

			const range = await fetch(new URL("/widget.js", server.url), {
				decompress: false,
				headers: { "Accept-Encoding": "gzip", Range: "bytes=0-9" },
			})
			const expected = gzipSync(WIDGET_JS)
			expect(range.status).toBe(206)
			expect(range.headers.get("Content-Encoding")).toBe("gzip")
			expect(range.headers.get("Content-Range")).toBe(`bytes 0-9/${expected.length}`)
			expect(new Uint8Array(await range.arrayBuffer())).toEqual(new Uint8Array(expected.subarray(0, 10)))
		} finally {
			await server.stop(true)
		}
	})

	it("returns 406 when no representation is acceptable", async () => {
		const uncompressed = createStaticResponder(fixtureDirs())
		const identityRejected = await uncompressed(request("/widget.js", "GET", { "Accept-Encoding": "identity;q=0" }))
		expect(identityRejected?.status).toBe(406)
		expect(identityRejected?.headers.get("Vary")).toBe("Accept-Encoding")
		expect(identityRejected?.headers.get("Cache-Control")).toBeNull()

		const missingVariant = await uncompressed(
			request("/widget.js", "GET", { "Accept-Encoding": "identity;q=0, br;q=1" }),
		)
		expect(missingVariant?.status).toBe(406)

		const compressedDirs = compressedFixtureDirs()
		rmSync(join(compressedDirs.widgetDist, "widget.js.br"))
		const compressed = createStaticResponder(compressedDirs)
		const allRejected = await compressed(
			request("/widget.js", "GET", { "Accept-Encoding": "identity;q=0, br;q=0, gzip;q=0" }),
		)
		expect(allRejected?.status).toBe(406)
		expect(allRejected?.headers.get("Vary")).toBe("Accept-Encoding")

		const unacceptedVariant = await compressed(
			request("/widget.js", "GET", { "Accept-Encoding": "identity;q=0, br;q=1" }),
		)
		expect(unacceptedVariant?.status).toBe(406)
	})
})
