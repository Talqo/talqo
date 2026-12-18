import { readdir, readFile, writeFile } from "node:fs/promises"
import { extname, join } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

const FIRST_DIRECTORY_ARG = 2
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

const directories = process.argv.slice(FIRST_DIRECTORY_ARG)
if (directories.length === 0) {
	throw new Error("Usage: bun compress-static.ts <directory>...")
}
for (const directory of directories) {
	await compressDirectory(directory)
}
