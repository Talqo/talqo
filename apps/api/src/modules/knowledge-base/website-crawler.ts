import { HTTP_STATUS } from "@/http/status.ts"
import { decodeHTMLAttribute } from "entities"
import ipaddr from "ipaddr.js"
import { lookup } from "node:dns"
import { request as httpRequest, type RequestOptions } from "node:http"
import { request as httpsRequest } from "node:https"
import { Readable } from "node:stream"

export enum NetworkFamily {
	IPv4 = 4,
	IPv6 = 6,
}
enum ByteSize {
	Megabyte = 1_048_576,
	HtmlMegabytes = 2,
	TotalHtmlMegabytes = 20,
	SitemapMegabytes = 5,
}
enum RedirectStatus {
	MovedPermanently = 301,
	Found = 302,
	SeeOther = 303,
	Temporary = 307,
	Permanent = 308,
}

export const MAX_WEBSITE_URL_LENGTH = 2048
export const MAX_WEBSITE_PAGES = 50
const MAX_HTML_BYTES = ByteSize.HtmlMegabytes * ByteSize.Megabyte
const MAX_TOTAL_HTML_BYTES = ByteSize.TotalHtmlMegabytes * ByteSize.Megabyte
const MAX_SITEMAP_BYTES = ByteSize.SitemapMegabytes * ByteSize.Megabyte
const MAX_SITEMAPS = 20
const MAX_SITEMAP_DEPTH = 5
const MAX_REDIRECTS = 5
const MAX_DISCOVERED_PAGES = 5000
const REQUEST_TIMEOUT_MS = 15_000
export const WEBSITE_CRAWL_TIMEOUT_MS = 120_000
const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443" }
const NETWORK_FAMILIES = new Map<number, NetworkFamily>([
	[NetworkFamily.IPv4, NetworkFamily.IPv4],
	[NetworkFamily.IPv6, NetworkFamily.IPv6],
])
const REDIRECT_STATUSES = new Set<number>([
	RedirectStatus.MovedPermanently,
	RedirectStatus.Found,
	RedirectStatus.SeeOther,
	RedirectStatus.Temporary,
	RedirectStatus.Permanent,
])
const ROBOT_RULE_FIELDS = new Set(["allow", "disallow"])
const XML_CONTENT_TYPES = new Set(["application/xml", "text/xml", "application/rss+xml"])
const HTML_CONTENT_TYPES = new Set(["text/html", "application/xhtml+xml"])

export type WebsiteCrawlFailure = "website-blocked" | "website-unreachable" | "website-too-large"
type CrawledPage = { url: string; html: Uint8Array }
type ResolvedAddress = { address: string; family: NetworkFamily }
type Resolve = (hostname: string) => Promise<Array<ResolvedAddress>>
type FetchResource = (url: URL, address: ResolvedAddress, timeoutMs: number, signal?: AbortSignal) => Promise<Response>

export type WebsiteCrawlerLimits = {
	maxPages: number
	maxHtmlBytes: number
	maxTotalHtmlBytes: number
	maxSitemapBytes: number
	maxSitemaps: number
	maxSitemapDepth: number
	maxRedirects: number
	maxDiscoveredPages: number
	requestTimeoutMs: number
	overallTimeoutMs: number
}

export type WebsiteCrawlerDependencies = {
	resolve?: Resolve
	fetchResource?: FetchResource
	now?: () => number
	signal?: AbortSignal
	allowLoopback?: boolean
	limits?: Partial<WebsiteCrawlerLimits>
}

const DEFAULT_LIMITS: WebsiteCrawlerLimits = {
	maxPages: MAX_WEBSITE_PAGES,
	maxHtmlBytes: MAX_HTML_BYTES,
	maxTotalHtmlBytes: MAX_TOTAL_HTML_BYTES,
	maxSitemapBytes: MAX_SITEMAP_BYTES,
	maxSitemaps: MAX_SITEMAPS,
	maxSitemapDepth: MAX_SITEMAP_DEPTH,
	maxRedirects: MAX_REDIRECTS,
	maxDiscoveredPages: MAX_DISCOVERED_PAGES,
	requestTimeoutMs: REQUEST_TIMEOUT_MS,
	overallTimeoutMs: WEBSITE_CRAWL_TIMEOUT_MS,
}

export class WebsiteCrawlError extends Error {
	constructor(readonly reason: WebsiteCrawlFailure) {
		super(reason)
	}
}

function blocked(): never {
	throw new WebsiteCrawlError("website-blocked")
}

function unreachable(): never {
	throw new WebsiteCrawlError("website-unreachable")
}

function tooLarge(): never {
	throw new WebsiteCrawlError("website-too-large")
}

function parseUrl(input: string | URL, base?: URL): URL {
	try {
		return input instanceof URL ? new URL(input) : new URL(input.trim(), base)
	} catch {
		return blocked()
	}
}

function assertSupportedUrl(url: URL): void {
	if (url.protocol !== "http:" && url.protocol !== "https:") blocked()
	if (url.username || url.password) blocked()
}

export function canonicalWebsiteUrl(input: string | URL, base?: URL): string {
	const url = parseUrl(input, base)
	assertSupportedUrl(url)
	url.hash = ""
	const canonical = url.href
	if (canonical.length > MAX_WEBSITE_URL_LENGTH) tooLarge()
	return canonical
}

function mediaType(response: Response): string {
	return (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? ""
}

function isSitemapLocation(url: URL, response?: Response): boolean {
	return url.pathname.toLowerCase().endsWith(".xml") || (response ? XML_CONTENT_TYPES.has(mediaType(response)) : false)
}

function isPublicAddress(value: string, allowLoopback: boolean): boolean {
	let parsed: ipaddr.IPv4 | ipaddr.IPv6
	try {
		parsed = ipaddr.parse(value)
	} catch {
		return false
	}
	const address =
		parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
			? (parsed as ipaddr.IPv6).toIPv4Address()
			: parsed
	const range = address.range()
	if (range === "loopback") return allowLoopback
	return range === "unicast"
}

async function defaultResolve(hostname: string): Promise<Array<ResolvedAddress>> {
	const addresses = await new Promise<Array<ResolvedAddress>>((resolve, reject) => {
		lookup(hostname, { all: true, verbatim: true }, (error, found) => {
			if (error) {
				reject(error)
				return
			}
			resolve(
				found.flatMap(({ address, family }) => {
					const networkFamily = NETWORK_FAMILIES.get(family)
					return networkFamily === undefined ? [] : [{ address, family: networkFamily }]
				}),
			)
		})
	})
	return addresses
}

function hostnameOf(url: URL): string {
	return url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname
}

function literalAddresses(hostname: string): Array<ResolvedAddress> | undefined {
	if (!ipaddr.isValid(hostname)) return undefined
	const parsed = ipaddr.parse(hostname)
	return [
		{
			address: parsed.toNormalizedString(),
			family: parsed.kind() === "ipv4" ? NetworkFamily.IPv4 : NetworkFamily.IPv6,
		},
	]
}

async function resolvedAddresses(hostname: string, resolve: Resolve): Promise<Array<ResolvedAddress>> {
	const literal = literalAddresses(hostname)
	if (literal) return literal
	try {
		return await resolve(hostname)
	} catch {
		return unreachable()
	}
}

async function resolvePublicAddresses(
	url: URL,
	resolve: Resolve,
	allowLoopback: boolean,
): Promise<Array<ResolvedAddress>> {
	const addresses = await resolvedAddresses(hostnameOf(url), resolve)
	if (addresses.some(({ address }) => !isPublicAddress(address, allowLoopback))) blocked()
	return addresses.length > 0 ? addresses : blocked()
}

function requestTarget(url: URL, address: ResolvedAddress): RequestOptions & { servername: string } {
	const port = url.port ? Number(url.port) : Number(DEFAULT_PORTS[url.protocol])
	return {
		protocol: url.protocol,
		hostname: address.address,
		family: address.family,
		port,
		path: `${url.pathname}${url.search}`,
		method: "GET",
		servername: hostnameOf(url),
		headers: {
			Accept: "text/html,application/xhtml+xml,application/xml,text/xml,text/plain;q=0.8,*/*;q=0.1",
			"Accept-Encoding": "identity",
			Host: url.host,
			"User-Agent": "Talqo/1.0",
		},
	}
}

async function defaultFetchResource(
	url: URL,
	address: ResolvedAddress,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<Response> {
	return new Promise<Response>((resolve, reject) => {
		const options = { ...requestTarget(url, address), signal }
		const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(options, (response) => {
			try {
				const headers = new Headers()
				for (const [name, value] of Object.entries(response.headers)) {
					if (Array.isArray(value)) {
						for (const item of value) headers.append(name, item)
					} else if (value !== undefined) headers.set(name, value)
				}
				const body = Readable.toWeb(response) as ReadableStream<Uint8Array>
				resolve(new Response(body, { status: response.statusCode ?? HTTP_STATUS.INTERNAL_SERVER_ERROR, headers }))
			} catch (error) {
				response.destroy()
				reject(error)
			}
		})
		request.setTimeout(timeoutMs, () => request.destroy(new Error("Website request timed out")))
		request.on("error", reject)
		request.end()
	})
}

type FetchedResource = { url: string; response: Response }

type CrawlContext = {
	resolve: Resolve
	fetchResource: FetchResource
	now: () => number
	signal?: AbortSignal
	allowLoopback: boolean
	limits: WebsiteCrawlerLimits
	deadline: number
	robots: RobotsRules
}

async function withinDeadline<T>(
	operation: Promise<T>,
	timeoutMs: number,
	onTimeout: () => void,
	signal?: AbortSignal,
): Promise<T> {
	if (timeoutMs <= 0 || signal?.aborted) {
		void operation.catch(() => undefined)
		onTimeout()
		return unreachable()
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	let expire: (() => void) | undefined
	const deadline = new Promise<never>((_, reject) => {
		expire = () => {
			reject(new WebsiteCrawlError("website-unreachable"))
			onTimeout()
		}
		timer = setTimeout(expire, timeoutMs)
		signal?.addEventListener("abort", expire, { once: true })
	})
	try {
		return await Promise.race([operation, deadline])
	} finally {
		if (timer) clearTimeout(timer)
		if (expire) signal?.removeEventListener("abort", expire)
	}
}

async function fetchOnce(url: URL, context: CrawlContext): Promise<Response> {
	const requestDeadline = Math.min(context.deadline, context.now() + context.limits.requestTimeoutMs)
	const addresses = await withinDeadline(
		resolvePublicAddresses(url, context.resolve, context.allowLoopback),
		requestDeadline - context.now(),
		() => undefined,
		context.signal,
	)
	for (const address of addresses) {
		const remaining = requestDeadline - context.now()
		const controller = new AbortController()
		try {
			return await withinDeadline(
				context.fetchResource(url, address, remaining, controller.signal),
				remaining,
				() => controller.abort(),
				context.signal,
			)
		} catch (error) {
			if (error instanceof WebsiteCrawlError && error.reason !== "website-unreachable") throw error
		}
	}
	return unreachable()
}

async function discardBody(response: Response): Promise<void> {
	await response.body?.cancel().catch(() => undefined)
}

function assertFetchable(url: URL, inScope: (url: URL) => boolean, context: CrawlContext, checkRobots: boolean): void {
	if (!inScope(url)) blocked()
	if (checkRobots && !context.robots.allows(url)) blocked()
}

async function finalResource(url: string, response: Response, acceptUnavailable: boolean): Promise<FetchedResource> {
	if (
		acceptUnavailable &&
		response.status >= HTTP_STATUS.BAD_REQUEST &&
		response.status < HTTP_STATUS.INTERNAL_SERVER_ERROR
	) {
		await discardBody(response)
		return { url, response }
	}
	if (response.ok) return { url, response }
	await discardBody(response)
	return unreachable()
}

async function redirectTarget(response: Response, base: URL, exhausted: boolean): Promise<string> {
	await discardBody(response)
	const location = response.headers.get("location")
	if (!location || exhausted) unreachable()
	return canonicalWebsiteUrl(location, base)
}

async function fetchFollowingRedirects(
	startUrl: string,
	context: CrawlContext,
	inScope: (url: URL) => boolean,
	checkRobots: boolean,
	acceptUnavailable = false,
): Promise<FetchedResource> {
	let current = canonicalWebsiteUrl(startUrl)
	for (let redirect = 0; redirect <= context.limits.maxRedirects; redirect += 1) {
		const parsed = new URL(current)
		assertFetchable(parsed, inScope, context, checkRobots)
		const response = await fetchOnce(parsed, context)
		if (!REDIRECT_STATUSES.has(response.status)) return finalResource(current, response, acceptUnavailable)
		current = await redirectTarget(response, parsed, redirect === context.limits.maxRedirects)
	}
	return unreachable()
}

function declaresMoreThan(response: Response, maximum: number): boolean {
	const declared = Number(response.headers.get("content-length"))
	return Number.isFinite(declared) && declared > maximum
}

type ReadContext = Pick<CrawlContext, "now" | "deadline" | "signal">

function shouldSkipUnavailablePage(error: unknown, context: ReadContext): boolean {
	return (
		error instanceof WebsiteCrawlError &&
		error.reason === "website-unreachable" &&
		!context.signal?.aborted &&
		context.now() < context.deadline
	)
}

async function readStream(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	maximum: number,
	context: ReadContext,
): Promise<Uint8Array> {
	const pieces: Array<Uint8Array> = []
	let total = 0
	try {
		while (true) {
			const { done, value } = await withinDeadline(
				reader.read(),
				context.deadline - context.now(),
				() => {
					void reader.cancel().catch(() => undefined)
				},
				context.signal,
			)
			if (done) break
			total += value.byteLength
			if (total > maximum) {
				await reader.cancel().catch(() => undefined)
				return tooLarge()
			}
			pieces.push(value)
		}
		return Buffer.concat(pieces)
	} catch (error) {
		await reader.cancel().catch(() => undefined)
		if (error instanceof WebsiteCrawlError) throw error
		return unreachable()
	}
}

async function readBounded(response: Response, maximum: number, context: ReadContext): Promise<Uint8Array> {
	if (declaresMoreThan(response, maximum)) {
		await discardBody(response)
		return tooLarge()
	}
	const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined
	if (!reader) return unreachable()
	try {
		return await readStream(reader, maximum, context)
	} catch (error) {
		if (error instanceof WebsiteCrawlError) throw error
		return unreachable()
	}
}

type RobotsRule = { path: string; allow: boolean }
type RobotsGroup = { agents: Array<string>; rules: Array<RobotsRule> }
type RobotsLine = { field: string; value: string }

class RobotsRules {
	private readonly groups: Array<RobotsGroup> = []

	addGroup(agents: Array<string>): RobotsGroup {
		const group: RobotsGroup = { agents, rules: [] }
		this.groups.push(group)
		return group
	}

	allows(url: URL): boolean {
		const matching = this.groups.filter((group) => group.agents.includes("talqo"))
		const groups = matching.length ? matching : this.groups.filter((group) => group.agents.includes("*"))
		const target = `${url.pathname}${url.search}`
		const rules = groups.flatMap((group) => group.rules).filter((rule) => pathMatches(rule.path, target))
		rules.sort((left, right) => right.path.length - left.path.length || Number(right.allow) - Number(left.allow))
		return rules[0]?.allow ?? true
	}
}

function lastPathSegmentMatches(
	segment: string,
	target: string,
	position: number,
	anchored: boolean,
	trailingStar: boolean,
): boolean {
	if (!anchored || trailingStar) return target.includes(segment, position)
	const start = target.length - segment.length
	return start >= position && target.startsWith(segment, start)
}

function wildcardPathMatches(pattern: string, target: string, anchored: boolean): boolean {
	const segments = pattern.split("*")
	const first = segments.shift() ?? ""
	if (!target.startsWith(first)) return false
	const last = segments.pop()
	if (last === undefined) return !anchored || target === pattern
	let position = first.length
	for (const segment of segments) {
		const found = target.indexOf(segment, position)
		if (found < 0) return false
		position = found + segment.length
	}
	return lastPathSegmentMatches(last, target, position, anchored, pattern.endsWith("*"))
}

function pathMatches(rule: string, target: string): boolean {
	if (!rule) return true
	const anchored = rule.endsWith("$")
	return wildcardPathMatches(anchored ? rule.slice(0, -1) : rule, target, anchored)
}

function robotsLine(rawLine: string): RobotsLine | undefined {
	const line = rawLine.split("#", 1)[0]?.trim()
	if (!line) return undefined
	const separator = line.indexOf(":")
	if (separator < 0) return undefined
	return { field: line.slice(0, separator).trim().toLowerCase(), value: line.slice(separator + 1).trim() }
}

function applyUserAgent(robots: RobotsRules, current: RobotsGroup | undefined, value: string): RobotsGroup {
	const group = current && !current.rules.length ? current : robots.addGroup([])
	group.agents.push(value.toLowerCase())
	return group
}

function applyRobotsRule(current: RobotsGroup | undefined, field: string, value: string): void {
	if (!current || !value || !ROBOT_RULE_FIELDS.has(field)) return
	current.rules.push({ path: value, allow: field === "allow" })
}

function parseRobots(text: string): RobotsRules {
	const robots = new RobotsRules()
	let current: RobotsGroup | undefined
	for (const rawLine of text.split(/\r?\n/)) {
		const line = robotsLine(rawLine)
		if (!line) continue
		if (line.field === "user-agent") current = applyUserAgent(robots, current, line.value)
		else applyRobotsRule(current, line.field, line.value)
	}
	return robots
}

async function loadRobots(origin: string, context: Omit<CrawlContext, "robots">): Promise<RobotsRules> {
	const requestUrl = new URL("/robots.txt", origin)
	const { response } = await fetchFollowingRedirects(
		requestUrl.href,
		{ ...context, robots: new RobotsRules() },
		(url) => sameOrigin(url, requestUrl),
		false,
		true,
	)
	if (response.status >= HTTP_STATUS.BAD_REQUEST && response.status < HTTP_STATUS.INTERNAL_SERVER_ERROR)
		return new RobotsRules()
	const maximum = context.limits.maxHtmlBytes
	return parseRobots(new TextDecoder().decode(await readBounded(response, maximum, context)))
}

type SitemapDocument = { kind: "index" | "pages"; locations: Array<string> }

function xmlChildren(node: Bun.XML.Node, name: string): Array<Bun.XML.Node> {
	return node.children.filter(
		(child): child is Bun.XML.Node =>
			typeof child === "object" && "name" in child && child.name.split(":").pop() === name,
	)
}

function sitemapLocation(entry: Bun.XML.Node): string {
	const locations = xmlChildren(entry, "loc")
	const location = locations[0]
	if (locations.length !== 1 || !location) unreachable()
	if (location.children.some((child) => typeof child === "object" && "name" in child)) unreachable()
	return location.children.filter((child) => typeof child === "string").join("")
}

function parseXmlDocument(xml: string): Bun.XML.Node {
	try {
		return Bun.XML.parse(xml, { compact: false })
	} catch {
		return unreachable()
	}
}

function parseSitemap(bytes: Uint8Array): SitemapDocument {
	const xml = new TextDecoder().decode(bytes)
	if (/<!DOCTYPE|<!ENTITY/i.test(xml)) unreachable()
	const document = parseXmlDocument(xml)
	const name = document.name.split(":").pop()
	if (name === "urlset") return { kind: "pages", locations: xmlChildren(document, "url").map(sitemapLocation) }
	if (name === "sitemapindex")
		return { kind: "index", locations: xmlChildren(document, "sitemap").map(sitemapLocation) }
	return unreachable()
}

function xhtmlAnchorHrefs(html: Uint8Array): Array<string> {
	let document: Bun.XML.Node
	try {
		document = Bun.XML.parse(new TextDecoder().decode(html), { compact: false })
	} catch {
		return unreachable()
	}
	const hrefs: Array<string> = []
	const stack = [document]
	while (stack.length > 0) {
		const node = stack.pop()
		if (!node) break
		const href = node.name.split(":").pop() === "a" ? node.attributes.href : undefined
		if (href) hrefs.push(href)
		for (let index = node.children.length - 1; index >= 0; index -= 1) {
			const child = node.children[index]
			if (typeof child === "object" && "name" in child) stack.push(child)
		}
	}
	return hrefs
}

function sameOrigin(url: URL, start: URL): boolean {
	return url.origin === start.origin
}

function withinStartPath(url: URL, start: URL): boolean {
	if (url.pathname === start.pathname) return true
	const prefix = start.pathname.endsWith("/") ? start.pathname : `${start.pathname}/`
	return url.pathname.startsWith(prefix)
}

function canonicalDiscoveredLink(raw: string, base: string, start: URL, sitemap: boolean): string | undefined {
	let canonical: string
	try {
		canonical = canonicalWebsiteUrl(raw, new URL(base))
	} catch (error) {
		if (error instanceof WebsiteCrawlError && error.reason === "website-too-large") throw error
		return undefined
	}
	const url = new URL(canonical)
	if (!sameOrigin(url, start) || (!sitemap && !withinStartPath(url, start))) return undefined
	return canonical
}

function assertPageCapacity(count: number, queued: number, limits: WebsiteCrawlerLimits): void {
	if (count >= limits.maxPages && queued > 0) tooLarge()
	if (queued > limits.maxDiscoveredPages) tooLarge()
}

type HtmlCollection = { pages: Array<CrawledPage>; finalPages: Set<string>; totalHtmlBytes: number }

async function storeHtmlPage(
	resource: FetchedResource,
	collection: HtmlCollection,
	context: CrawlContext,
	required = true,
): Promise<CrawledPage | undefined> {
	if (collection.finalPages.has(resource.url)) {
		await discardBody(resource.response)
		return undefined
	}
	if (!HTML_CONTENT_TYPES.has(mediaType(resource.response))) {
		await discardBody(resource.response)
		if (required) return unreachable()
		return undefined
	}
	const declared = Number(resource.response.headers.get("content-length")) || 0
	if (collection.totalHtmlBytes + declared > context.limits.maxTotalHtmlBytes) {
		await discardBody(resource.response)
		return tooLarge()
	}
	const html = await readBounded(resource.response, context.limits.maxHtmlBytes, context)
	if (collection.totalHtmlBytes + html.byteLength > context.limits.maxTotalHtmlBytes) tooLarge()
	collection.totalHtmlBytes += html.byteLength
	collection.finalPages.add(resource.url)
	const page = { url: resource.url, html }
	collection.pages.push(page)
	return page
}

class SitemapCrawler {
	private readonly visitedSitemaps = new Set<string>()
	private readonly requestedSitemaps = new Set<string>()
	private readonly pageQueue: Array<string> = []
	private disallowedPages = false
	private readonly queuedPages = new Set<string>()
	private readonly start: URL
	private readonly context: CrawlContext

	constructor(start: URL, context: CrawlContext) {
		this.start = start
		this.context = context
		this.requestedSitemaps.add(start.href)
	}

	async crawl(initial: FetchedResource): Promise<Array<CrawledPage>> {
		const collection: HtmlCollection = { pages: [], finalPages: new Set(), totalHtmlBytes: 0 }
		await this.collect(initial, 0)
		if (!this.pageQueue.length && this.disallowedPages) blocked()
		await this.fetchQueuedPages(collection)
		return collection.pages
	}

	private async collect(resource: FetchedResource, depth: number): Promise<void> {
		if (depth > this.context.limits.maxSitemapDepth || this.visitedSitemaps.size >= this.context.limits.maxSitemaps) {
			await discardBody(resource.response)
			tooLarge()
		}
		this.visitedSitemaps.add(resource.url)
		if (!isSitemapLocation(new URL(resource.url), resource.response)) {
			await discardBody(resource.response)
			unreachable()
		}
		const sitemap = parseSitemap(
			await readBounded(resource.response, this.context.limits.maxSitemapBytes, this.context),
		)
		if (sitemap.kind === "index") await this.collectIndex(sitemap, resource, depth)
		else this.queuePages(sitemap, resource)
	}

	private async collectIndex(sitemap: SitemapDocument, resource: FetchedResource, depth: number): Promise<void> {
		for (const location of sitemap.locations) {
			const canonical = canonicalDiscoveredLink(location, resource.url, this.start, true)
			if (!canonical || this.visitedSitemaps.has(canonical) || this.requestedSitemaps.has(canonical)) continue
			const nested = await this.fetchNestedSitemap(canonical)
			if (this.visitedSitemaps.has(nested.url)) {
				await discardBody(nested.response)
				continue
			}
			await this.collect(nested, depth + 1)
		}
	}

	private async fetchNestedSitemap(url: string): Promise<FetchedResource> {
		if (this.requestedSitemaps.size >= this.context.limits.maxSitemaps) tooLarge()
		this.requestedSitemaps.add(url)
		return this.fetchPage(url)
	}

	private async fetchPage(url: string): Promise<FetchedResource> {
		return fetchFollowingRedirects(url, this.context, (candidate) => sameOrigin(candidate, this.start), true)
	}

	private queuePages(sitemap: SitemapDocument, resource: FetchedResource): void {
		for (const location of sitemap.locations) {
			const canonical = canonicalDiscoveredLink(location, resource.url, this.start, true)
			if (!canonical || this.queuedPages.has(canonical)) continue
			if (!this.context.robots.allows(new URL(canonical))) {
				this.disallowedPages = true
				continue
			}
			this.queuedPages.add(canonical)
			this.pageQueue.push(canonical)
			this.assertQueueCapacity()
		}
	}

	private assertQueueCapacity(): void {
		if (this.pageQueue.length > this.context.limits.maxPages) tooLarge()
		if (this.pageQueue.length > this.context.limits.maxDiscoveredPages) tooLarge()
	}

	private async fetchQueuedPages(collection: HtmlCollection): Promise<void> {
		let position = 0
		for (const candidate of this.pageQueue) {
			assertPageCapacity(collection.pages.length, this.pageQueue.length - position, this.context.limits)
			position += 1
			try {
				const resource = await this.fetchPage(candidate)
				await storeHtmlPage(resource, collection, this.context, false)
			} catch (error) {
				if (!shouldSkipUnavailablePage(error, this.context)) throw error
			}
		}
	}
}

async function crawlSitemap(start: URL, initial: FetchedResource, context: CrawlContext): Promise<Array<CrawledPage>> {
	return new SitemapCrawler(start, context).crawl(initial)
}

class BreadthFirstCrawler {
	private readonly queue: Array<string>
	private readonly queued: Set<string>
	private readonly collection: HtmlCollection
	private readonly start: URL
	private readonly initial: FetchedResource
	private readonly context: CrawlContext

	constructor(start: URL, initial: FetchedResource, context: CrawlContext) {
		this.queue = [initial.url]
		this.queued = new Set(this.queue)
		this.collection = { pages: [], finalPages: new Set(), totalHtmlBytes: 0 }
		this.start = start
		this.initial = initial
		this.context = context
	}

	async crawl(): Promise<Array<CrawledPage>> {
		let position = 0
		for (const candidate of this.queue) {
			assertPageCapacity(this.collection.pages.length, this.queue.length - position, this.context.limits)
			position += 1
			const required = candidate === this.initial.url
			try {
				const resource = await this.fetchCandidate(candidate)
				const page = await storeHtmlPage(resource, this.collection, this.context, required)
				if (page) this.enqueueLinks(page, resource)
			} catch (error) {
				if (required || !shouldSkipUnavailablePage(error, this.context)) throw error
			}
		}
		return this.collection.pages
	}

	private inScope(url: URL): boolean {
		return sameOrigin(url, this.start) && withinStartPath(url, this.start)
	}

	private async fetchCandidate(candidate: string): Promise<FetchedResource> {
		if (candidate === this.initial.url) return this.initial
		return fetchFollowingRedirects(candidate, this.context, (url) => this.inScope(url), true)
	}

	private enqueueLinks(page: CrawledPage, resource: FetchedResource): void {
		if (mediaType(resource.response) === "application/xhtml+xml") {
			for (const href of xhtmlAnchorHrefs(page.html)) this.enqueue(href, resource.url)
			return
		}
		new HTMLRewriter()
			.on("a[href]", {
				element: (element) => {
					const href = element.getAttribute("href")
					if (href) this.enqueue(decodeHTMLAttribute(href), resource.url)
				},
			})
			.transform(page.html)
	}

	private enqueue(raw: string, baseUrl: string): void {
		const canonical = canonicalDiscoveredLink(raw, baseUrl, this.start, false)
		if (!canonical || this.queued.has(canonical) || !this.context.robots.allows(new URL(canonical))) return
		this.queued.add(canonical)
		this.queue.push(canonical)
		if (this.queue.length > this.context.limits.maxDiscoveredPages) tooLarge()
	}
}

async function crawlBreadthFirst(
	start: URL,
	initial: FetchedResource,
	context: CrawlContext,
): Promise<Array<CrawledPage>> {
	return new BreadthFirstCrawler(start, initial, context).crawl()
}

export async function crawlWebsite(
	startUrl: string,
	dependencies: WebsiteCrawlerDependencies = {},
): Promise<Array<CrawledPage>> {
	const start = new URL(canonicalWebsiteUrl(startUrl))
	const limits = { ...DEFAULT_LIMITS, ...dependencies.limits }
	const now = dependencies.now ?? Date.now
	const context: Omit<CrawlContext, "robots"> = {
		resolve: dependencies.resolve ?? defaultResolve,
		fetchResource: dependencies.fetchResource ?? defaultFetchResource,
		now,
		signal: dependencies.signal,
		allowLoopback: dependencies.allowLoopback ?? false,
		limits,
		deadline: now() + limits.overallTimeoutMs,
	}
	const robots = await loadRobots(start.origin, context)
	const fullContext = { ...context, robots }
	const sitemap = isSitemapLocation(start)
	const initial = await fetchFollowingRedirects(
		start.href,
		fullContext,
		(url) => sameOrigin(url, start) && (sitemap || withinStartPath(url, start)),
		true,
	)
	return isSitemapLocation(new URL(initial.url), initial.response)
		? crawlSitemap(start, initial, fullContext)
		: crawlBreadthFirst(start, initial, fullContext)
}
