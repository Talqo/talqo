import { afterEach, describe, expect, it } from "bun:test"
import { createServer } from "node:http"

import {
	canonicalWebsiteUrl,
	crawlWebsite,
	MAX_WEBSITE_URL_LENGTH,
	NetworkFamily,
	type WebsiteCrawlerDependencies,
	type WebsiteCrawlerLimits,
	WebsiteCrawlError,
	type WebsiteCrawlFailure,
} from "./website-crawler.ts"

const PUBLIC_ADDRESS = { address: "93.184.216.34", family: NetworkFamily.IPv4 }
const LOOPBACK_ADDRESS = { address: "127.0.0.1", family: NetworkFamily.IPv4 }
const originalNodeEnv = process.env.NODE_ENV

afterEach(() => {
	if (originalNodeEnv === undefined) delete process.env.NODE_ENV
	else process.env.NODE_ENV = originalNodeEnv
})

function html(content = "<html><body>Page</body></html>"): Response {
	return new Response(content, { headers: { "Content-Type": "text/html; charset=utf-8" } })
}

function xml(content: string): Response {
	return new Response(content, { headers: { "Content-Type": "application/xml" } })
}

type Reply = Response | ((url: URL) => Response | Promise<Response>)

function fakeCrawler(routes: Record<string, Reply>, limits?: Partial<WebsiteCrawlerLimits>) {
	const requests: Array<string> = []
	const addresses: Array<string> = []
	const timeouts: Array<number> = []
	const dependencies: WebsiteCrawlerDependencies = {
		resolve: async () => [PUBLIC_ADDRESS],
		fetchResource: async (url, address, timeoutMs) => {
			const path = `${url.pathname}${url.search}`
			requests.push(path)
			addresses.push(address.address)
			timeouts.push(timeoutMs)
			const reply = routes[path]
			if (!reply) {
				if (path === "/robots.txt") return new Response(null, { status: 404 })
				return new Response("missing", { status: 404 })
			}
			return typeof reply === "function" ? reply(url) : reply
		},
		limits,
	}
	return { dependencies, requests, addresses, timeouts }
}

function paths(pages: Awaited<ReturnType<typeof crawlWebsite>>): Array<string> {
	return pages.map(({ url }) => {
		const parsed = new URL(url)
		return `${parsed.pathname}${parsed.search}`
	})
}

function failureOf(action: () => unknown): WebsiteCrawlFailure {
	try {
		action()
	} catch (error) {
		if (error instanceof WebsiteCrawlError) return error.reason
		throw error
	}
	throw new Error("expected the action to fail")
}

describe("canonical website URLs", () => {
	it("normalizes URL instances, case, default ports, and fragments", () => {
		expect(canonicalWebsiteUrl(new URL("https://EXAMPLE.test:443/docs/../page#frag"))).toBe("https://example.test/page")
	})

	it("trims input and resolves it against a base", () => {
		expect(canonicalWebsiteUrl("  /next  ", new URL("https://example.test/docs/page"))).toBe(
			"https://example.test/next",
		)
	})

	it("rejects unparseable, non-HTTP, and credentialed input", () => {
		for (const input of ["not a url", "/relative", "ftp://example.test/", "https://user:pass@example.test/"]) {
			expect(failureOf(() => canonicalWebsiteUrl(input))).toBe("website-blocked")
		}
	})

	it("allows URLs at the character cap and rejects longer ones", () => {
		const exact = `https://example.test/${"a".repeat(MAX_WEBSITE_URL_LENGTH - "https://example.test/".length)}`
		expect(canonicalWebsiteUrl(exact)).toBe(exact)
		expect(failureOf(() => canonicalWebsiteUrl(`${exact}a`))).toBe("website-too-large")
	})
})

describe("website sitemaps", () => {
	it("follows nested same-origin indexes in order and decodes XML entities", async () => {
		const { dependencies } = fakeCrawler({
			"/root.xml": xml(`<sitemapindex>
				<sitemap><loc>https://example.test/one.xml?a=1&amp;b=2</loc></sitemap>
				<sitemap><loc>https://example.test/two.xml</loc></sitemap>
			</sitemapindex>`),
			"/one.xml?a=1&b=2": xml(`<urlset><url><loc>https://example.test/a#fragment</loc></url></urlset>`),
			"/two.xml": xml(`<urlset>
				<url><loc>https://example.test/a</loc></url>
				<url><loc>https://example.test/b?x=1&amp;y=2</loc></url>
				<url><loc>https://other.test/outside</loc></url>
			</urlset>`),
			"/a": html("A"),
			"/b?x=1&y=2": html("B"),
		})

		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)

		expect(paths(pages)).toEqual(["/a", "/b?x=1&y=2"])
	})

	it("reads namespaced sitemap indexes and locations with attributes and CDATA", async () => {
		const { dependencies } = fakeCrawler({
			"/root.xml": xml(`<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
				<sm:sitemap><sm:loc>https://example.test/pages.xml</sm:loc></sm:sitemap>
			</sm:sitemapindex>`),
			"/pages.xml": xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
				<url><loc xml:space="preserve"> <![CDATA[https://example.test/a?x=1&]]><!-- URL text continues --><?crawler ignore?>y=2 </loc></url>
				<url><loc>https://example.test/b</loc></url>
			</urlset>`),
			"/a?x=1&y=2": html("A"),
			"/b": html("B"),
		})

		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)

		expect(paths(pages)).toEqual(["/a?x=1&y=2", "/b"])
	})

	it("rejects malformed and non-sitemap XML documents", async () => {
		for (const document of [
			"<urlset><url>",
			"<urlset><url></urlset>",
			"<not-a-sitemap><loc>https://example.test/a</loc></not-a-sitemap>",
			"<!DOCTYPE urlset [<!ENTITY xxe SYSTEM 'file:///etc/passwd'>]><urlset><url><loc>&xxe;</loc></url></urlset>",
			"<!DOCTYPE urlset [<!ENTITY page 'https://example.test/a'>]><urlset><url><loc>&page;</loc></url></urlset>",
			"<urlset/><urlset/>",
		]) {
			const { dependencies, requests } = fakeCrawler({ "/root.xml": xml(document) })
			await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
				reason: "website-unreachable",
			})
			expect(requests).toEqual(["/robots.txt", "/root.xml"])
		}
	})

	it("fails rather than indexing only the first pages at the sitemap page cap", async () => {
		const { dependencies } = fakeCrawler(
			{
				"/root.xml": xml(
					"<urlset><url><loc>https://example.test/a</loc></url><url><loc>https://example.test/b</loc></url></urlset>",
				),
				"/a": html("A"),
			},
			{ maxPages: 1 },
		)

		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("bounds nested sitemap indexes", async () => {
		const { dependencies } = fakeCrawler(
			{ "/root.xml": xml("<sitemapindex><sitemap><loc>https://example.test/child.xml</loc></sitemap></sitemapindex>") },
			{ maxSitemaps: 0 },
		)
		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("bounds nested sitemap depth", async () => {
		const { dependencies } = fakeCrawler(
			{
				"/root.xml": xml("<sitemapindex><sitemap><loc>https://example.test/child.xml</loc></sitemap></sitemapindex>"),
				"/child.xml": xml("<urlset><url><loc>https://example.test/a</loc></url></urlset>"),
			},
			{ maxSitemapDepth: 0 },
		)
		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("resolves an empty sitemap index to no pages", async () => {
		const { dependencies } = fakeCrawler({ "/root.xml": xml("<sitemapindex></sitemapindex>") })
		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).resolves.toEqual([])
	})

	it("rejects sitemap entries without a usable location", async () => {
		for (const document of [
			"<urlset><url><lastmod>2020-01-01</lastmod></url></urlset>",
			"<urlset><url><loc><nested/></loc></url></urlset>",
			"<urlset><url><loc>https://example.test/a<nested/></loc></url></urlset>",
			"<urlset><url><loc>https://example.test/a</loc><loc>https://example.test/b</loc></url></urlset>",
		]) {
			const { dependencies } = fakeCrawler({ "/root.xml": xml(document) })
			await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
				reason: "website-unreachable",
			})
		}
	})

	it("accepts numeric sitemap locations", async () => {
		const { dependencies } = fakeCrawler({
			"/root.xml": xml("<urlset><url><loc>42</loc></url></urlset>"),
			"/42": html("Numeric"),
		})
		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)
		expect(paths(pages)).toEqual(["/42"])
	})

	it("collects each nested sitemap once when locations repeat or redirect", async () => {
		let cancelled = false
		let oneRequests = 0
		const { dependencies, requests } = fakeCrawler({
			"/root.xml": xml(`<sitemapindex>
				<sitemap><loc>https://example.test/one.xml</loc></sitemap>
				<sitemap><loc>https://example.test/two.xml</loc></sitemap>
				<sitemap><loc>https://example.test/one.xml</loc></sitemap>
			</sitemapindex>`),
			"/one.xml": () => {
				oneRequests += 1
				if (oneRequests === 1) return xml("<urlset><url><loc>https://example.test/a</loc></url></urlset>")
				return new Response(
					new ReadableStream<Uint8Array>({
						cancel() {
							cancelled = true
						},
					}),
					{ headers: { "Content-Type": "application/xml" } },
				)
			},
			"/two.xml": new Response(null, { status: 302, headers: { Location: "/one.xml" } }),
			"/a": html("A"),
		})
		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)
		expect(paths(pages)).toEqual(["/a"])
		expect(requests).toEqual(["/robots.txt", "/root.xml", "/one.xml", "/two.xml", "/one.xml", "/a"])
		expect(cancelled).toBe(true)
	})

	it("counts requested sitemap aliases toward the sitemap cap", async () => {
		const { dependencies, requests } = fakeCrawler(
			{
				"/root.xml": xml(`<sitemapindex>
					<sitemap><loc>https://example.test/one.xml</loc></sitemap>
					<sitemap><loc>https://example.test/two.xml</loc></sitemap>
					<sitemap><loc>https://example.test/three.xml</loc></sitemap>
				</sitemapindex>`),
				"/one.xml": xml("<urlset></urlset>"),
				"/two.xml": new Response(null, { status: 302, headers: { Location: "/one.xml" } }),
			},
			{ maxSitemaps: 3 },
		)

		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
		expect(requests).not.toContain("/three.xml")
	})

	it("skips unavailable and non-HTML sitemap pages", async () => {
		const { dependencies } = fakeCrawler({
			"/root.xml": xml(`<urlset>
				<url><loc>https://example.test/document.pdf</loc></url>
				<url><loc>https://example.test/missing</loc></url>
				<url><loc>https://example.test/error</loc></url>
				<url><loc>https://example.test/good</loc></url>
			</urlset>`),
			"/document.pdf": new Response("pdf", { headers: { "Content-Type": "application/pdf" } }),
			"/error": new Response("error", { status: 500 }),
			"/good": html("Good"),
		})

		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)

		expect(paths(pages)).toEqual(["/good"])
	})

	it("fails as blocked when robots excludes every sitemap page", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/robots.txt": new Response("User-agent: *\nDisallow: /private", {
				headers: { "Content-Type": "text/plain" },
			}),
			"/root.xml": xml("<urlset><url><loc>https://example.test/private</loc></url></urlset>"),
		})

		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-blocked",
		})
		expect(requests).not.toContain("/private")
	})

	it("rejects nested sitemaps that are not XML", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/root.xml": xml(`<sitemapindex>
				<sitemap><loc>https://other.test/elsewhere.xml</loc></sitemap>
				<sitemap><loc>https://example.test/child</loc></sitemap>
			</sitemapindex>`),
			"/child": html("Not a sitemap"),
		})
		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
		expect(requests).not.toContain("/elsewhere.xml")
	})

	it("treats XML content types without an .xml path as sitemaps", async () => {
		const { dependencies } = fakeCrawler({
			"/sitemap": xml("<urlset><url><loc>https://example.test/a</loc></url></urlset>"),
			"/a": html("A"),
		})
		const pages = await crawlWebsite("https://example.test/sitemap", dependencies)
		expect(paths(pages)).toEqual(["/a"])
	})

	it("skips sitemap locations disallowed by robots", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/robots.txt": new Response("User-agent: *\nDisallow: /private\n", {
				headers: { "Content-Type": "text/plain" },
			}),
			"/root.xml": xml(
				"<urlset><url><loc>https://example.test/private</loc></url><url><loc>https://example.test/public</loc></url></urlset>",
			),
			"/public": html("Public"),
		})
		const pages = await crawlWebsite("https://example.test/root.xml", dependencies)
		expect(paths(pages)).toEqual(["/public"])
		expect(requests).not.toContain("/private")
	})

	it("fails when discovered sitemap pages exceed the discovery cap", async () => {
		const { dependencies } = fakeCrawler(
			{
				"/root.xml": xml(
					"<urlset><url><loc>https://example.test/a</loc></url><url><loc>https://example.test/b</loc></url></urlset>",
				),
			},
			{ maxDiscoveredPages: 1 },
		)
		await expect(crawlWebsite("https://example.test/root.xml", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})
})

describe("website breadth-first crawling", () => {
	it("discovers anchors in document order with decoded attributes and preserves the original HTML", async () => {
		const content = `<A HREF="/docs/a?x=1&amp;y=2">Café<a href="/docs/b">B</a>
			<a>Missing</a><a href="">Empty</a><a href="/docs/b#again">Duplicate</a>`
		const { dependencies } = fakeCrawler({
			"/docs/": html(content),
			"/docs/a?x=1&y=2": html("A"),
			"/docs/b": html("B"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/a?x=1&y=2", "/docs/b"])
		expect(pages[0]?.html).toEqual(new TextEncoder().encode(content))
	})

	it.each(["iframe", "noembed", "noframes", "plaintext", "script/", "style/"])(
		"does not discover markup inside HTML <%s>",
		async (tag) => {
			const { dependencies, requests } = fakeCrawler({
				"/docs/": html(`<a href="/docs/real">Real</a><${tag}><a href="/docs/fake">Text</a>`),
				"/docs/real": html("Real"),
				"/docs/fake": html("Not a link"),
			})

			const pages = await crawlWebsite("https://example.test/docs/", dependencies)

			expect(paths(pages)).toEqual(["/docs/", "/docs/real"])
			expect(requests).not.toContain("/docs/fake")
		},
	)

	it("discovers links after abruptly closed comments and HTML comment closing sequences", async () => {
		const { dependencies } = fakeCrawler({
			"/docs/": html(`<!--><a href="/docs/a">A</a><!---><a href="/docs/b">B</a>
				<!-- <a href="/docs/fake">Hidden</a> --!><a href="/docs/c">C</a>`),
			"/docs/a": html("A"),
			"/docs/b": html("B"),
			"/docs/c": html("C"),
			"/docs/fake": html("Not a link"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/a", "/docs/b", "/docs/c"])
	})

	it("discovers foreign-content links without interpreting CDATA as markup", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/docs/": html(`<svg><![CDATA[<a href="/docs/fake">Text</a>]]>
				<a href="/docs/svg">SVG</a><foreignObject><a href="/docs/html">HTML</a></foreignObject></svg>
				<math><mtext><a href="/docs/math">MathML</a></mtext></math>
				</svg></math><iframe><a href="/docs/fake">Text</a></iframe>`),
			"/docs/svg": html("SVG"),
			"/docs/html": html("HTML"),
			"/docs/math": html("MathML"),
			"/docs/fake": html("Not a link"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/svg", "/docs/html", "/docs/math"])
		expect(requests).not.toContain("/docs/fake")
	})

	it("uses XML parsing rules for XHTML responses", async () => {
		const content = `<?xml version="1.0"?>
			<html xmlns="http://www.w3.org/1999/xhtml"><body>
				<?fixture > <a href="/docs/fake"/> ?>
				<![CDATA[<a href="/docs/fake">Text</a>]]>
				<script src="/app.js"/><a href="/docs/real?x=1&amp;y=2">Real</a>
			</body></html>`
		const { dependencies, requests } = fakeCrawler({
			"/docs/": new Response(content, { headers: { "Content-Type": "application/xhtml+xml; charset=utf-8" } }),
			"/docs/real?x=1&y=2": html("Real"),
			"/docs/fake": html("Not a link"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/real?x=1&y=2"])
		expect(requests).not.toContain("/docs/fake")
		expect(pages[0]?.html).toEqual(new TextEncoder().encode(content))
	})

	it("deduplicates fragments and enforces origin and path scope", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/docs": html(`<a href="/docs/a#one">one</a><a href="/docs/a#two">two</a>
				<a href="/docs/a?x=1#three">three</a><a href="mailto:a@example.test">mail</a>
				<a href="https://other.test/docs/other">other origin</a><a href="/outside">outside</a>
				<a href="/docs-secret">sibling</a><a href="/docs2/escape">sibling directory</a>`),
			"/docs/a": html("A"),
			"/docs/a?x=1": html("Query"),
		})

		const pages = await crawlWebsite("https://EXAMPLE.test:443/docs/../docs#start", dependencies)

		expect(paths(pages)).toEqual(["/docs", "/docs/a", "/docs/a?x=1"])
		expect(requests).not.toContain("/outside")
		expect(requests).not.toContain("/docs-secret")
		expect(requests).not.toContain("/docs2/escape")
		const bodies = pages.map(({ html: bytes }) => new TextDecoder().decode(bytes))
		expect(bodies[0]).toContain("/docs/a#one")
		expect(bodies.slice(1)).toEqual(["A", "Query"])
	})

	it("enforces allow and disallow rules, including a more specific Talqo group", async () => {
		const robots = `User-agent: *
Disallow: /docs/
Allow: /docs/public

User-agent: Talqo
Disallow:
Disallow: /docs/private
Allow: /docs/special`
		const { dependencies, requests } = fakeCrawler({
			"/robots.txt": new Response(robots, { headers: { "Content-Type": "text/plain" } }),
			"/docs/": html(`<a href="/docs/private">private</a><a href="/docs/public">public</a>
				<a href="/docs/special">special</a>`),
			"/docs/public": html("Public"),
			"/docs/special": html("Special"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/public", "/docs/special"])
		expect(requests).not.toContain("/docs/private")
	})

	it("supports anchored and wildcard robots rules", async () => {
		const robots = `User-agent: *
Disallow: /docs/hidden$
Disallow: /docs/*.pdf
Disallow: /docs/*.html$`
		const { dependencies, requests } = fakeCrawler({
			"/robots.txt": new Response(robots, { headers: { "Content-Type": "text/plain" } }),
			"/docs/": html(`<a href="/docs/hidden">hidden</a><a href="/docs/hidden-extra">extra</a>
				<a href="/docs/a.pdf">pdf</a><a href="/docs/a.txt">txt</a><a href="/docs/secret.html">secret</a>`),
			"/docs/hidden-extra": html("Extra"),
			"/docs/a.txt": html("Text"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/", "/docs/hidden-extra", "/docs/a.txt"])
		expect(requests).not.toContain("/docs/hidden")
		expect(requests).not.toContain("/docs/a.pdf")
		expect(requests).not.toContain("/docs/secret.html")
	})

	it("matches wildcard-heavy robots rules without regular-expression backtracking", async () => {
		const path = `/${"a".repeat(200)}`
		const rule = `/*${"a*".repeat(14)}b`
		const { dependencies } = fakeCrawler({
			"/robots.txt": new Response(`User-agent: *\nDisallow: ${rule}`, {
				headers: { "Content-Type": "text/plain" },
			}),
			[path]: html("Allowed"),
		})

		const pages = await crawlWebsite(`https://example.test${path}`, dependencies)

		expect(paths(pages)).toEqual([path])
	})

	it("ignores malformed robots lines", async () => {
		const robots = [
			"Disallow: /early",
			"not a robots line",
			"Crawl-delay: 10",
			"User-agent: talqo",
			"User-agent: *",
			"Allow: /",
		].join("\r\n")
		const { dependencies } = fakeCrawler({
			"/robots.txt": new Response(robots, { headers: { "Content-Type": "text/plain" } }),
			"/": html('<a href="/page">page</a>'),
			"/page": html("Page"),
		})

		const pages = await crawlWebsite("https://example.test/", dependencies)

		expect(paths(pages)).toEqual(["/", "/page"])
	})

	it("follows same-origin robots redirects before applying the rules", async () => {
		const { dependencies, requests } = fakeCrawler({
			"/robots.txt": new Response(null, { status: 302, headers: { Location: "/robots-rules.txt" } }),
			"/robots-rules.txt": new Response("User-agent: *\nAllow: /docs/\n"),
			"/docs/": html("Allowed"),
		})

		const pages = await crawlWebsite("https://example.test/docs/", dependencies)

		expect(paths(pages)).toEqual(["/docs/"])
		expect(requests).toEqual(["/robots.txt", "/robots-rules.txt", "/docs/"])
	})

	it("discards a missing robots response body before continuing", async () => {
		let cancelled = false
		const body = new ReadableStream<Uint8Array>({
			cancel() {
				cancelled = true
			},
		})
		const { dependencies } = fakeCrawler({
			"/robots.txt": new Response(body, { status: 404 }),
			"/": html("Allowed"),
		})

		const pages = await crawlWebsite("https://example.test/", dependencies)

		expect(paths(pages)).toEqual(["/"])
		expect(cancelled).toBe(true)
	})

	it("treats every robots client error as no restrictions and discards its body", async () => {
		for (const status of [401, 403, 418, 499]) {
			let cancelled = false
			const body = new ReadableStream<Uint8Array>({
				cancel() {
					cancelled = true
				},
			})
			const { dependencies } = fakeCrawler({
				"/robots.txt": new Response(body, { status }),
				"/": html("Allowed"),
			})

			const pages = await crawlWebsite("https://example.test/", dependencies)

			expect(paths(pages)).toEqual(["/"])
			expect(cancelled).toBe(true)
		}
	})

	it("fails on an off-scope redirect", async () => {
		const { dependencies } = fakeCrawler({
			"/docs/": new Response(null, { status: 302, headers: { Location: "https://other.test/docs/" } }),
		})
		await expect(crawlWebsite("https://example.test/docs/", dependencies)).rejects.toMatchObject({
			reason: "website-blocked",
		})
	})

	it("bounds redirect chains", async () => {
		const { dependencies } = fakeCrawler(
			{ "/docs/": new Response(null, { status: 302, headers: { Location: "/docs/" } }) },
			{ maxRedirects: 0 },
		)
		await expect(crawlWebsite("https://example.test/docs/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("fails with pending in-scope pages at the page cap", async () => {
		const { dependencies } = fakeCrawler(
			{
				"/docs/": html('<a href="/docs/a">A</a><a href="/docs/b">B</a>'),
				"/docs/a": html("A"),
			},
			{ maxPages: 1 },
		)
		await expect(crawlWebsite("https://example.test/docs/", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("allows exactly the page cap", async () => {
		const { dependencies } = fakeCrawler(
			{
				"/docs/": html('<a href="/docs/a">A</a>'),
				"/docs/a": html("A"),
			},
			{ maxPages: 2 },
		)
		await expect(crawlWebsite("https://example.test/docs/", dependencies)).resolves.toHaveLength(2)
	})

	it("stores a page once when queued links redirect to it", async () => {
		const { dependencies } = fakeCrawler({
			"/": html('<a href="/a">a</a><a href="/b">b</a>'),
			"/a": new Response(null, { status: 302, headers: { Location: "/b" } }),
			"/b": html("B"),
		})

		const pages = await crawlWebsite("https://example.test/", dependencies)

		expect(paths(pages)).toEqual(["/", "/b"])
		expect(pages).toHaveLength(2)
	})

	it("fails when discovered pages exceed the discovery cap", async () => {
		const { dependencies } = fakeCrawler(
			{ "/": html('<a href="/a">a</a><a href="/b">b</a>') },
			{ maxDiscoveredPages: 2 },
		)
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("skips unavailable and non-HTML discovered links without losing valid pages", async () => {
		const { dependencies } = fakeCrawler({
			"/": html(`<a href="/document.pdf">PDF</a><a href="/feed.xml">Feed</a>
				<a href="/missing">Missing</a><a href="/error">Error</a><a href="/good">Good</a>`),
			"/document.pdf": new Response("pdf", { headers: { "Content-Type": "application/pdf" } }),
			"/feed.xml": xml("<urlset></urlset>"),
			"/error": new Response("error", { status: 500 }),
			"/good": html("Good"),
		})

		const pages = await crawlWebsite("https://example.test/", dependencies)

		expect(paths(pages)).toEqual(["/", "/good"])
	})
})

describe("website network and response safety", () => {
	it("rejects private and loopback addresses without an explicit opt-in in every environment", async () => {
		for (const environment of ["production", "test"]) {
			process.env.NODE_ENV = environment
			for (const host of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "[::ffff:127.0.0.1]"]) {
				const { dependencies, requests } = fakeCrawler({})
				await expect(crawlWebsite(`http://${host}/`, dependencies)).rejects.toMatchObject({ reason: "website-blocked" })
				expect(requests).toEqual([])
			}
		}
	})

	it("rejects a hostname that resolves to any non-public address", async () => {
		process.env.NODE_ENV = "production"
		const { dependencies, requests } = fakeCrawler({})
		dependencies.resolve = async () => [PUBLIC_ADDRESS, LOOPBACK_ADDRESS]
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-blocked",
		})
		expect(requests).toEqual([])
	})

	it("fails when DNS resolution fails", async () => {
		const { dependencies, requests } = fakeCrawler({})
		dependencies.resolve = async () => {
			throw new Error("dns failure")
		}
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
		expect(requests).toEqual([])
	})

	it("blocks hostnames that resolve to no addresses", async () => {
		const { dependencies, requests } = fakeCrawler({})
		dependencies.resolve = async () => []
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-blocked",
		})
		expect(requests).toEqual([])
	})

	it("resolves literal public IPv4 hosts without DNS", async () => {
		const { dependencies, requests } = fakeCrawler({ "/": html("Literal") })
		dependencies.resolve = async () => {
			throw new Error("literal hosts must not resolve")
		}
		const pages = await crawlWebsite("http://93.184.216.34/", dependencies)
		expect(paths(pages)).toEqual(["/"])
		expect(requests).toEqual(["/robots.txt", "/"])
	})

	it("resolves literal public IPv6 hosts without DNS", async () => {
		const { dependencies } = fakeCrawler({ "/": html("Literal") })
		dependencies.resolve = async () => {
			throw new Error("literal hosts must not resolve")
		}
		const pages = await crawlWebsite("http://[2606:4700::1111]/", dependencies)
		expect(paths(pages)).toEqual(["/"])
	})

	it("re-resolves every discovered page and rejects a DNS change", async () => {
		process.env.NODE_ENV = "production"
		const { dependencies } = fakeCrawler({
			"/": html('<a href="/next">next</a>'),
		})
		const resolutions = [[PUBLIC_ADDRESS], [PUBLIC_ADDRESS], [LOOPBACK_ADDRESS]]
		dependencies.resolve = async () => resolutions.shift() ?? [PUBLIC_ADDRESS]
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-blocked",
		})
		expect(resolutions).toHaveLength(0)
	})

	it("uses the validated resolved address for the actual connection", async () => {
		const hosts: Array<string | null> = []
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				const { pathname } = new URL(request.url)
				hosts.push(request.headers.get("host"))
				if (pathname === "/robots.txt") return new Response(null, { status: 404 })
				if (pathname === "/docs/") return html("Pinned")
				return new Response(null, { status: 404 })
			},
		})
		try {
			const pages = await crawlWebsite(`http://public-fixture.test:${server.port}/docs/`, {
				resolve: async () => [LOOPBACK_ADDRESS],
				allowLoopback: true,
			})
			expect(new TextDecoder().decode(pages[0]?.html)).toBe("Pinned")
			expect(hosts).toEqual([`public-fixture.test:${server.port}`, `public-fixture.test:${server.port}`])
		} finally {
			await server.stop(true)
		}
	})

	it("falls back to the remaining validated addresses after a connection failure", async () => {
		const second = { address: "93.184.216.35", family: NetworkFamily.IPv4 }
		const { dependencies, addresses } = fakeCrawler({ "/": html("Fallback") })
		dependencies.resolve = async () => [PUBLIC_ADDRESS, second]
		const fetchResource = dependencies.fetchResource
		const attempts: Array<string> = []
		dependencies.fetchResource = async (url, address, timeoutMs, signal) => {
			attempts.push(address.address)
			if (address.address === PUBLIC_ADDRESS.address) throw new Error("IPv4 egress unavailable")
			if (!fetchResource) throw new Error("Missing fake fetcher")
			return fetchResource(url, address, timeoutMs, signal)
		}

		const pages = await crawlWebsite("https://example.test/", dependencies)

		expect(paths(pages)).toEqual(["/"])
		expect(attempts).toEqual([PUBLIC_ADDRESS.address, second.address, PUBLIC_ADDRESS.address, second.address])
		expect(addresses).toEqual([second.address, second.address])
	})

	it("settles as unreachable when an origin returns a nonstandard HTTP status", async () => {
		const server = createServer((request, response) => {
			response.writeHead(600, { "Content-Type": "text/html" })
			response.end("Invalid for Response")
		})
		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", resolve)
		})
		const address = server.address()
		if (address === null || typeof address === "string") throw new Error("Missing test server port")
		try {
			await expect(
				crawlWebsite(`http://public-fixture.test:${address.port}/`, {
					resolve: async () => [LOOPBACK_ADDRESS],
					allowLoopback: true,
					limits: { overallTimeoutMs: 1000 },
				}),
			).rejects.toMatchObject({ reason: "website-unreachable" })
		} finally {
			await new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error) reject(error)
					else resolve()
				})
			})
		}
	})

	it("rejects non-HTML pages", async () => {
		const { dependencies } = fakeCrawler({
			"/": new Response("{}", { headers: { "Content-Type": "application/json" } }),
		})
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("rejects server errors and redirects without a location", async () => {
		const serverError = fakeCrawler({ "/": new Response("boom", { status: 500 }) })
		await expect(crawlWebsite("https://example.test/", serverError.dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
		const redirect = fakeCrawler({ "/": new Response(null, { status: 302 }) })
		await expect(crawlWebsite("https://example.test/", redirect.dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("rejects HTML responses without a readable body", async () => {
		const { dependencies } = fakeCrawler({
			"/": new Response(null, { headers: { "Content-Type": "text/html" } }),
		})
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("rejects streams that fail mid-body", async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("<html>part"))
				controller.error(new Error("connection reset"))
			},
		})
		const { dependencies } = fakeCrawler({
			"/": new Response(stream, { headers: { "Content-Type": "text/html" } }),
		})
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("rejects oversized declared and streamed page bodies", async () => {
		const declared = fakeCrawler({ "/": html("12345") }, { maxHtmlBytes: 4 })
		await expect(crawlWebsite("https://example.test/", declared.dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("12345"))
				controller.close()
			},
		})
		const streamed = fakeCrawler(
			{ "/": new Response(stream, { headers: { "Content-Type": "text/html" } }) },
			{ maxHtmlBytes: 4 },
		)
		await expect(crawlWebsite("https://example.test/", streamed.dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("rejects oversized sitemaps and total HTML", async () => {
		const sitemap = fakeCrawler({ "/root.xml": xml("<urlset></urlset>") }, { maxSitemapBytes: 4 })
		await expect(crawlWebsite("https://example.test/root.xml", sitemap.dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
		const total = fakeCrawler(
			{ "/": html('<a href="/next">1</a>'), "/next": html("12345") },
			{ maxHtmlBytes: 100, maxTotalHtmlBytes: 25 },
		)
		await expect(crawlWebsite("https://example.test/", total.dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})

	it("bounds per-request and overall time", async () => {
		const perRequest = fakeCrawler({ "/": html() }, { requestTimeoutMs: 123, overallTimeoutMs: 1000 })
		perRequest.dependencies.now = () => 0
		await expect(crawlWebsite("https://example.test/", perRequest.dependencies)).resolves.toHaveLength(1)
		expect(perRequest.timeouts).toEqual([123, 123])

		let time = 0
		const overall = fakeCrawler({}, { overallTimeoutMs: 100 })
		overall.dependencies.now = () => {
			time += 60
			return time
		}
		await expect(crawlWebsite("https://example.test/", overall.dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("handles late rejections from operations started after the deadline", async () => {
		const { dependencies } = fakeCrawler({}, { overallTimeoutMs: 0 })
		dependencies.resolve = async () => {
			throw new Error("late DNS rejection")
		}

		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
		await Bun.sleep(0)
	})

	it("enforces the overall deadline during DNS resolution", async () => {
		const { dependencies } = fakeCrawler({}, { overallTimeoutMs: 20, requestTimeoutMs: 1000 })
		dependencies.resolve = () => new Promise(() => {})

		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("enforces the overall deadline and cancellation while streaming a body", async () => {
		let timer: ReturnType<typeof setInterval> | undefined
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				timer = setInterval(() => controller.enqueue(new Uint8Array([65])), 5)
			},
			cancel() {
				if (timer) clearInterval(timer)
			},
		})
		const { dependencies } = fakeCrawler(
			{ "/": new Response(stream, { headers: { "Content-Type": "text/html" } }) },
			{ overallTimeoutMs: 20, requestTimeoutMs: 1000 },
		)

		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("aborts an in-flight body read through the caller signal", async () => {
		const stream = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) })
		const { dependencies } = fakeCrawler(
			{ "/": new Response(stream, { headers: { "Content-Type": "text/html" } }) },
			{ overallTimeoutMs: 1000 },
		)
		dependencies.signal = AbortSignal.timeout(20)

		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-unreachable",
		})
	})

	it("rejects canonical URLs beyond the character cap", async () => {
		const { dependencies } = fakeCrawler({
			"/": html(`<a href="/${"a".repeat(2048)}">too long</a>`),
		})
		await expect(crawlWebsite("https://example.test/", dependencies)).rejects.toMatchObject({
			reason: "website-too-large",
		})
	})
})
