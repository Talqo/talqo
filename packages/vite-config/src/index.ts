import type { Plugin, ResolvedConfig } from "vite"

import { readdir, readFile, writeFile } from "node:fs/promises"
import { extname, join, resolve } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

const COMPRESSIBLE_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".map", ".mjs", ".svg", ".txt", ".xml"])

async function compressFile(file: string): Promise<void> {
	if (!COMPRESSIBLE_EXTENSIONS.has(extname(file).toLowerCase())) {
		return
	}
	const content = await readFile(file)
	await writeFile(`${file}.br`, brotliCompressSync(content))
	await writeFile(`${file}.gz`, gzipSync(content))
}

async function compressDirectory(directory: string): Promise<void> {
	const entries = await readdir(directory, { withFileTypes: true })
	for (const entry of entries) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) {
			await compressDirectory(path)
		} else if (entry.isFile()) {
			await compressFile(path)
		}
	}
}

export function compressStaticPlugin(): Plugin {
	let outDir = ""
	return {
		name: "talqo-compress-static",
		apply: "build",
		enforce: "post",
		configResolved(config: ResolvedConfig) {
			outDir = resolve(config.root, config.build.outDir)
		},
		async closeBundle() {
			if (outDir) await compressDirectory(outDir)
		},
	}
}
