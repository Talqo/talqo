import { afterEach, expect, it } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"

const script = join(import.meta.dirname, "compress-static.ts")
const roots: Array<string> = []

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

it("compresses nested text assets and remains safe to rerun", () => {
	const root = mkdtempSync(join(tmpdir(), "talqo-compress-static-"))
	roots.push(root)
	mkdirSync(join(root, "assets"))
	const asset = join(root, "assets", "app.js")
	const content = "console.log('compressed asset')"
	writeFileSync(asset, content)
	writeFileSync(join(root, "image.png"), "not a text asset")

	execFileSync(process.execPath, [script, root])
	execFileSync(process.execPath, [script, root])

	expect(readFileSync(asset, "utf8")).toBe(content)
	expect(brotliDecompressSync(readFileSync(`${asset}.br`)).toString()).toBe(content)
	expect(gunzipSync(readFileSync(`${asset}.gz`)).toString()).toBe(content)
	expect(existsSync(`${asset}.br.br`)).toBe(false)
	expect(existsSync(join(root, "image.png.br"))).toBe(false)
	expect(existsSync(join(root, "image.png.gz"))).toBe(false)
})

it("fails visibly when no input directory is supplied", () => {
	const result = spawnSync(process.execPath, [script], { encoding: "utf8" })
	expect(result.status).not.toBe(0)
	expect(result.stderr).toContain("Usage: bun compress-static.ts")
})
