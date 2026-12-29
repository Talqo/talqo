import { describe, expect, it } from "bun:test"

import { env as runtimeEnv, parseEnv } from "./env.ts"

const APP_SECRET = Buffer.alloc(32, 7).toString("base64url")
const DOCLING = "http://docling:5001"
const BASE = {
	APP_SECRET,
	DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
	TALQO_DOCLING_URL: DOCLING,
	NODE_ENV: "production",
}

describe("parseEnv", () => {
	it("allows an operating-system-assigned API port and rejects out-of-range ports", () => {
		const base = {
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "production",
		}
		expect(parseEnv({ ...base, TALQO_API_PORT: "0" }).TALQO_API_PORT).toBe(0)
		expect(() => parseEnv({ ...base, TALQO_API_PORT: "-1" })).toThrow(/TALQO_API_PORT/)
		expect(() => parseEnv({ ...base, TALQO_API_PORT: "65536" })).toThrow(/TALQO_API_PORT/)
		expect(() => parseEnv({ ...base, TALQO_API_PORT: "" })).toThrow(/TALQO_API_PORT/)
	})

	it("accepts a valid configuration and defaults the port", () => {
		const env = parseEnv({
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "development",
		})

		expect(env.DATABASE_URL).toBe("postgres://talqo:talqo@127.0.0.1:5432/talqo")
		expect(env.TALQO_API_PORT).toBe(3000)
		expect(env.NODE_ENV).toBe("development")
		expect(env.TALQO_CHAT_DAILY_MESSAGE_LIMIT).toBe(100)
		expect(env.TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP).toBe(2)
		expect(env.TALQO_TRUSTED_PROXY_CIDRS).toEqual([])
		expect(env.TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH).toBe(64)
		expect(env.TALQO_CHAT_MAX_INPUT_CHARACTERS).toBe(400_000)
		expect(env.TALQO_CHAT_MAX_OUTPUT_TOKENS).toBe(16_384)
		expect(env.TALQO_CHAT_GENERATION_TIMEOUT_SECONDS).toBe(120)
		expect(env.TALQO_SERVE_STATIC).toBe(false)
		expect(env.TALQO_MCP_ALLOW_STDIO).toBe(true)
		expect(env.TALQO_WEB_DIST).toBeUndefined()
		expect(env.TALQO_WIDGET_DIST).toBeUndefined()
	})

	it("parses the static serving switch and dist overrides", () => {
		const env = parseEnv({
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "production",
			TALQO_SERVE_STATIC: "true",
			TALQO_WEB_DIST: "/app/apps/web/dist",
			TALQO_WIDGET_DIST: "/app/apps/widget/dist",
		})

		expect(env.TALQO_SERVE_STATIC).toBe(true)
		expect(env.TALQO_WEB_DIST).toBe("/app/apps/web/dist")
		expect(env.TALQO_WIDGET_DIST).toBe("/app/apps/widget/dist")
	})

	it("controls loopback crawling independently of NODE_ENV", () => {
		expect(parseEnv({ ...BASE, NODE_ENV: "test" }).TALQO_ALLOW_LOOPBACK_CRAWLING).toBe(false)
		expect(
			parseEnv({ ...BASE, NODE_ENV: "test", TALQO_ALLOW_LOOPBACK_CRAWLING: "true" }).TALQO_ALLOW_LOOPBACK_CRAWLING,
		).toBe(true)
		expect(() => parseEnv({ ...BASE, TALQO_ALLOW_LOOPBACK_CRAWLING: "true" })).toThrow(/not available in production/)
		expect(() => parseEnv({ ...BASE, TALQO_ALLOW_LOOPBACK_CRAWLING: "yes" })).toThrow(/TALQO_ALLOW_LOOPBACK_CRAWLING/)
	})

	it("rejects an invalid static serving switch", () => {
		expect(() =>
			parseEnv({
				APP_SECRET,
				DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
				TALQO_DOCLING_URL: DOCLING,
				NODE_ENV: "development",
				TALQO_SERVE_STATIC: "yes",
			}),
		).toThrow(/TALQO_SERVE_STATIC/)
	})

	it("parses the stdio MCP switch and rejects invalid values", () => {
		const base = {
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "production",
		}
		expect(parseEnv({ ...base, TALQO_MCP_ALLOW_STDIO: "false" }).TALQO_MCP_ALLOW_STDIO).toBe(false)
		expect(parseEnv({ ...base, TALQO_MCP_ALLOW_STDIO: "true" }).TALQO_MCP_ALLOW_STDIO).toBe(true)
		expect(() => parseEnv({ ...base, TALQO_MCP_ALLOW_STDIO: "0" })).toThrow(/TALQO_MCP_ALLOW_STDIO/)
	})

	it("parses chat policy and trusted proxy CIDRs", () => {
		const env = parseEnv({
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "test",
			TALQO_CHAT_DAILY_MESSAGE_LIMIT: "7",
			TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP: "3",
			TALQO_TRUSTED_PROXY_CIDRS: "10.0.0.0/8, 2001:db8::/32",
			TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH: "96",
			TALQO_CHAT_MAX_INPUT_CHARACTERS: "1234",
			TALQO_CHAT_MAX_OUTPUT_TOKENS: "512",
			TALQO_CHAT_GENERATION_TIMEOUT_SECONDS: "9",
		})

		expect(env).toMatchObject({
			TALQO_CHAT_DAILY_MESSAGE_LIMIT: 7,
			TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP: 3,
			TALQO_TRUSTED_PROXY_CIDRS: ["10.0.0.0/8", "2001:db8::/32"],
			TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH: 96,
			TALQO_CHAT_MAX_INPUT_CHARACTERS: 1234,
			TALQO_CHAT_MAX_OUTPUT_TOKENS: 512,
			TALQO_CHAT_GENERATION_TIMEOUT_SECONDS: 9,
		})
	})

	it("rejects invalid chat policy, IPv6 prefixes, and proxy CIDRs", () => {
		const base = {
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			TALQO_DOCLING_URL: DOCLING,
			NODE_ENV: "test",
		}
		expect(() => parseEnv({ ...base, TALQO_CHAT_DAILY_MESSAGE_LIMIT: "0" })).toThrow()
		expect(() => parseEnv({ ...base, TALQO_CHAT_GENERATION_TIMEOUT_SECONDS: "301" })).toThrow()
		expect(() => parseEnv({ ...base, TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH: "129" })).toThrow()
		expect(() => parseEnv({ ...base, TALQO_TRUSTED_PROXY_CIDRS: "not-a-cidr" })).toThrow(/valid CIDRs/)
	})

	it("rejects an invalid NODE_ENV", () => {
		expect(() =>
			parseEnv({ DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo", NODE_ENV: "staging" }),
		).toThrow(/NODE_ENV/)
	})

	it("rejects a missing APP_SECRET", () => {
		expect(() =>
			parseEnv({
				DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
				TALQO_DOCLING_URL: DOCLING,
				NODE_ENV: "production",
			}),
		).toThrow(/APP_SECRET/)
	})

	it("rejects an APP_SECRET shorter than 32 decoded bytes", () => {
		expect(() =>
			parseEnv({
				APP_SECRET: Buffer.alloc(31).toString("base64url"),
				DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
				TALQO_DOCLING_URL: DOCLING,
				NODE_ENV: "development",
			}),
		).toThrow(/APP_SECRET/)
	})

	it("rejects a non-base64url APP_SECRET", () => {
		expect(() =>
			parseEnv({
				APP_SECRET: "not+base64/value=",
				DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
				TALQO_DOCLING_URL: DOCLING,
				NODE_ENV: "development",
			}),
		).toThrow(/APP_SECRET/)
	})

	it("rejects zero-filled APP_SECRET in production", () => {
		expect(() =>
			parseEnv({
				APP_SECRET: Buffer.alloc(32).toString("base64url"),
				DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
				TALQO_DOCLING_URL: DOCLING,
				NODE_ENV: "production",
			}),
		).toThrow(/APP_SECRET must not be zero-filled in production[\s\S]*at APP_SECRET/)
	})

	it("accepts an APP_SECRET that merely contains a zero byte in production", () => {
		const secret = Buffer.alloc(32, 7)
		secret[10] = 0

		expect(parseEnv({ ...BASE, APP_SECRET: secret.toString("base64url") }).NODE_ENV).toBe("production")
	})

	it("requires the deployment-wired Docling endpoint", () => {
		const base = {
			APP_SECRET,
			DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo",
			NODE_ENV: "production",
		}
		expect(() => parseEnv(base)).toThrow(/TALQO_DOCLING_URL/)
		expect(parseEnv({ ...base, TALQO_DOCLING_URL: DOCLING }).TALQO_DOCLING_URL).toBe(DOCLING)
	})

	it("rejects a missing NODE_ENV", () => {
		expect(() =>
			parseEnv({ DATABASE_URL: "postgres://talqo:talqo@127.0.0.1:5432/talqo", TALQO_DOCLING_URL: DOCLING }),
		).toThrow(/NODE_ENV/)
	})

	it("rejects a missing DATABASE_URL", () => {
		expect(() => parseEnv({ NODE_ENV: "development" })).toThrow(/DATABASE_URL/)
	})

	it("rejects an invalid DATABASE_URL", () => {
		expect(() => parseEnv({ DATABASE_URL: "not-a-url" })).toThrow(/DATABASE_URL/)
	})
})

describe("env accessors", () => {
	it("exposes the validated process configuration through every getter", () => {
		const loaded = parseEnv(process.env)

		expect(Object.keys(loaded)).toContain("DATABASE_URL")
		for (const key of Object.keys(loaded)) {
			expect(runtimeEnv[key as keyof typeof loaded]).toEqual(loaded[key as keyof typeof loaded])
		}
	})
})
