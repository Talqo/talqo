import { API_PREFIX } from "@/http/route-match.ts"

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
const REVALIDATE_CACHE = "no-cache"
const NOT_ACCEPTABLE_STATUS = 406
const WIDGET_PATHS = new Set(["/widget.js", "/widget-chat.js", "/preview.html"])
const QUALITY_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/
const IMPLICIT_IDENTITY_QUALITY = Number.MIN_VALUE
const IDENTITY_PRIORITY = 2
const COMPRESSED_ENCODINGS = [
	{ coding: "br", extension: ".br", priority: 0 },
	{ coding: "gzip", extension: ".gz", priority: 1 },
] as const

type CompressedCoding = (typeof COMPRESSED_ENCODINGS)[number]["coding"]
type EncodingCandidate =
	| { coding: CompressedCoding; extension: string; quality: number; priority: number }
	| { coding: "identity"; quality: number; priority: number }

type StaticDirs = {
	webDist?: string
	widgetDist?: string
}

// Reads raw env so tests can pass explicit values; parseEnv still validates first.
export function resolveStaticDirs(source: Record<string, string | undefined> = process.env): StaticDirs {
	if (source.TALQO_SERVE_STATIC !== "true") {
		return {}
	}
	const webDist = source.TALQO_WEB_DIST
	const widgetDist = source.TALQO_WIDGET_DIST
	return {
		...(webDist ? { webDist } : {}),
		...(widgetDist ? { widgetDist } : {}),
	}
}

function parseAcceptEncoding(header: string): Map<string, number> {
	const weights = new Map<string, number>()
	for (const item of header.split(",")) {
		const [codingPart = "", ...params] = item.split(";")
		const coding = codingPart.trim().toLowerCase()
		if (!coding) {
			continue
		}
		let quality = 1
		for (const param of params) {
			const [name = "", ...valueParts] = param.split("=")
			if (name.trim().toLowerCase() !== "q") {
				continue
			}
			const value = valueParts.join("=").trim()
			quality = QUALITY_PATTERN.test(value) ? Number(value) : 0
			break
		}
		weights.set(coding, quality)
	}
	return weights
}

function acceptedWeight(weights: Map<string, number>, coding: string): number | undefined {
	const explicit = weights.get(coding)
	if (explicit !== undefined) {
		return explicit
	}
	return weights.get("*")
}

function negotiationCandidates(header: string | null): Array<EncodingCandidate> {
	if (header === null) {
		return [{ coding: "identity", quality: 1, priority: IDENTITY_PRIORITY }]
	}
	const weights = parseAcceptEncoding(header)
	const candidates: Array<EncodingCandidate> = []
	for (const { coding, extension, priority } of COMPRESSED_ENCODINGS) {
		const quality = acceptedWeight(weights, coding) ?? 0
		if (quality > 0) {
			candidates.push({ coding, extension, quality, priority })
		}
	}
	const identityWeight = acceptedWeight(weights, "identity")
	if (identityWeight === undefined) {
		candidates.push({ coding: "identity", quality: IMPLICIT_IDENTITY_QUALITY, priority: IDENTITY_PRIORITY })
	} else if (identityWeight > 0) {
		candidates.push({ coding: "identity", quality: identityWeight, priority: IDENTITY_PRIORITY })
	}
	candidates.sort((left, right) => right.quality - left.quality || left.priority - right.priority)
	return candidates
}

async function fileResponse(file: string, cache: string | undefined, url: URL, request: Request): Promise<Response> {
	const headers: Record<string, string> = { Vary: "Accept-Encoding" }
	if (cache === "versioned") {
		headers["Cache-Control"] = url.search ? IMMUTABLE_CACHE : REVALIDATE_CACHE
	} else if (cache) {
		headers["Cache-Control"] = cache
	}
	const original = Bun.file(file)
	for (const candidate of negotiationCandidates(request.headers.get("Accept-Encoding"))) {
		if (candidate.coding === "identity") {
			headers["Content-Type"] = original.type
			return new Response(original, { headers })
		}
		const variant = Bun.file(`${file}${candidate.extension}`)
		if (await variant.exists()) {
			headers["Content-Type"] = original.type
			headers["Content-Encoding"] = candidate.coding
			return new Response(variant, { headers })
		}
	}
	return new Response(null, { status: NOT_ACCEPTABLE_STATUS, headers: { Vary: "Accept-Encoding" } })
}

async function assetResponse(webDist: string | undefined, url: URL, request: Request): Promise<Response | null> {
	const parts = url.pathname.slice("/assets/".length).split("/")
	if (!webDist || !parts.every((part) => part && part !== "." && part !== ".." && !part.includes("\0"))) {
		return null
	}
	const file = `${webDist}/assets/${parts.join("/")}`
	return (await Bun.file(file).exists()) ? fileResponse(file, IMMUTABLE_CACHE, url, request) : null
}

async function documentResponse(webIndex: string | undefined, url: URL, request: Request): Promise<Response | null> {
	if (webIndex && (await Bun.file(webIndex).exists())) {
		if (url.pathname !== "/health" && !url.pathname.startsWith(`${API_PREFIX}/`)) {
			return fileResponse(webIndex, REVALIDATE_CACHE, url, request)
		}
	}
	return null
}

// Lives in the process entry, not the Hono app, so API routes never mix with UI
// files. Served from the same origin, session cookies stay same-site with no CORS.
export function createStaticResponder({
	webDist,
	widgetDist,
}: StaticDirs): (request: Request) => Promise<Response | null> {
	const exact: Record<string, { file: string; cache: string }> = widgetDist
		? {
				"/widget.js": { file: `${widgetDist}/widget.js`, cache: "versioned" },
				"/widget-chat.js": { file: `${widgetDist}/widget-chat.js`, cache: "versioned" },
				"/preview.html": { file: `${widgetDist}/preview.html`, cache: REVALIDATE_CACHE },
			}
		: {}
	const webIndex = webDist ? `${webDist}/index.html` : undefined

	return async function respond(request: Request): Promise<Response | null> {
		if (request.method !== "GET" && request.method !== "HEAD") {
			return null
		}
		const url = new URL(request.url)
		if (WIDGET_PATHS.has(url.pathname)) {
			const hit = exact[url.pathname]
			return hit && (await Bun.file(hit.file).exists()) ? fileResponse(hit.file, hit.cache, url, request) : null
		}
		if (url.pathname.startsWith("/assets/")) {
			return assetResponse(webDist, url, request)
		}
		return documentResponse(webIndex, url, request)
	}
}
