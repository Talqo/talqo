import { afterEach, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { build } from "vite"

import { compressStaticPlugin } from "./index.ts"

const roots: Array<string> = []

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

it("compresses Vite output and copied public assets", async () => {
	const root = mkdtempSync(join(tmpdir(), "talqo-vite-config-"))
	roots.push(root)
	mkdirSync(join(root, "src"))
	mkdirSync(join(root, "public"))
	const content = "console.log('compressed asset')"
	writeFileSync(join(root, "index.html"), '<script type="module" src="/src/main.ts"></script>')
	writeFileSync(join(root, "src", "main.ts"), content)
	writeFileSync(join(root, "public", "image.png"), "not a text asset")

	await build({
		root,
		configFile: false,
		logLevel: "silent",
		plugins: [compressStaticPlugin()],
		build: { outDir: "dist", emptyOutDir: true },
	})

	const outDir = join(root, "dist")
	const index = join(outDir, "index.html")
	expect(brotliDecompressSync(readFileSync(`${index}.br`)).toString()).toBe(readFileSync(index, "utf8"))
	expect(gunzipSync(readFileSync(`${index}.gz`)).toString()).toBe(readFileSync(index, "utf8"))
	expect(existsSync(join(outDir, "image.png.br"))).toBe(false)
	expect(existsSync(join(outDir, "image.png.gz"))).toBe(false)

	const assets = readdirSync(join(outDir, "assets"))
	const script = assets.find((name) => name.endsWith(".js"))
	if (!script) throw new Error("expected Vite to emit a JavaScript asset")
	const asset = join(outDir, "assets", script)
	expect(readFileSync(asset, "utf8")).toContain("compressed asset")
	expect(brotliDecompressSync(readFileSync(`${asset}.br`)).toString()).toBe(readFileSync(asset, "utf8"))
	expect(existsSync(`${asset}.br.br`)).toBe(false)
})
