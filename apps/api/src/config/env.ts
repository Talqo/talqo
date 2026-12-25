import ipaddr from "ipaddr.js"
import { z } from "zod"

const DEFAULT_API_PORT = 3000
const MAX_PORT = 65_535
const MIN_APP_SECRET_BYTES = 32
export const MAX_CHAT_INPUT_CHARACTERS = 400_000
const DEFAULT_CHAT_DAILY_MESSAGE_LIMIT = 100
const DEFAULT_CHAT_CONCURRENCY_LIMIT = 2
const DEFAULT_ANALYSIS_MAX_CONVERSATIONS = 10_000
const MAX_IPV6_PREFIX_LENGTH = 128
const DEFAULT_IPV6_PREFIX_LENGTH = 64
const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 16_384
const DEFAULT_CHAT_GENERATION_TIMEOUT_SECONDS = 120
const MAX_CHAT_GENERATION_TIMEOUT_SECONDS = 300

const positiveSafeInteger = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const trustedCidrsSchema = z
	.string()
	.default("")
	.transform((value, context) => {
		const cidrs = value
			.split(",")
			.map((cidr) => cidr.trim())
			.filter(Boolean)
		try {
			for (const cidr of cidrs) ipaddr.parseCIDR(cidr)
		} catch {
			context.addIssue({ code: "custom", message: "TALQO_TRUSTED_PROXY_CIDRS must contain valid CIDRs" })
			return z.NEVER
		}
		return cidrs
	})

const appSecretSchema = z
	.string()
	.regex(/^[A-Za-z0-9_-]+$/, "APP_SECRET must be base64url encoded")
	.refine((value) => Buffer.from(value, "base64url").byteLength >= MIN_APP_SECRET_BYTES, {
		error: `APP_SECRET must decode to at least ${MIN_APP_SECRET_BYTES} bytes`,
	})

const envSchema = z
	.object({
		APP_SECRET: appSecretSchema,
		DATABASE_URL: z.url({
			protocol: /^postgres(ql)?$/,
			error: "DATABASE_URL must be a valid postgres:// connection string",
		}),
		TALQO_CHAT_DAILY_MESSAGE_LIMIT: positiveSafeInteger.default(DEFAULT_CHAT_DAILY_MESSAGE_LIMIT),
		TALQO_ANALYSIS_MAX_CONVERSATIONS: positiveSafeInteger.default(DEFAULT_ANALYSIS_MAX_CONVERSATIONS),
		TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP: positiveSafeInteger.default(DEFAULT_CHAT_CONCURRENCY_LIMIT),
		TALQO_TRUSTED_PROXY_CIDRS: trustedCidrsSchema,
		TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH: z.coerce
			.number()
			.int()
			.min(1)
			.max(MAX_IPV6_PREFIX_LENGTH)
			.default(DEFAULT_IPV6_PREFIX_LENGTH),
		TALQO_CHAT_MAX_INPUT_CHARACTERS: positiveSafeInteger
			.max(MAX_CHAT_INPUT_CHARACTERS)
			.default(MAX_CHAT_INPUT_CHARACTERS),
		TALQO_CHAT_MAX_OUTPUT_TOKENS: positiveSafeInteger.default(DEFAULT_CHAT_MAX_OUTPUT_TOKENS),
		TALQO_CHAT_GENERATION_TIMEOUT_SECONDS: positiveSafeInteger
			.max(MAX_CHAT_GENERATION_TIMEOUT_SECONDS)
			.default(DEFAULT_CHAT_GENERATION_TIMEOUT_SECONDS),
		TALQO_API_PORT: z
			.string()
			.trim()
			.min(1)
			.pipe(z.coerce.number<string>().int().nonnegative().max(MAX_PORT))
			.default(DEFAULT_API_PORT),
		TALQO_SERVE_STATIC: z
			.enum(["true", "false"])
			.default("false")
			.transform((value) => value === "true"),
		TALQO_MCP_ALLOW_STDIO: z
			.enum(["true", "false"])
			.default("true")
			.transform((value) => value === "true"),
		TALQO_UPLOAD_DIR: z.string().min(1).optional(),
		TALQO_WEB_DIST: z.string().min(1).optional(),
		TALQO_WIDGET_DIST: z.string().min(1).optional(),
		TALQO_DOCLING_URL: z.url({ protocol: /^https?$/ }),
		TALQO_ALLOW_LOOPBACK_CRAWLING: z
			.enum(["true", "false"])
			.default("false")
			.transform((value) => value === "true"),
		NODE_ENV: z.enum(["development", "production", "test"]),
	})
	.superRefine((env, context) => {
		if (env.NODE_ENV !== "production") return
		if (env.TALQO_ALLOW_LOOPBACK_CRAWLING) {
			context.addIssue({
				code: "custom",
				path: ["TALQO_ALLOW_LOOPBACK_CRAWLING"],
				message: "Loopback crawling is not available in production",
			})
		}
		if (Buffer.from(env.APP_SECRET, "base64url").every((byte) => byte === 0)) {
			context.addIssue({
				code: "custom",
				path: ["APP_SECRET"],
				message: "APP_SECRET must not be zero-filled in production",
			})
		}
	})

type Env = z.infer<typeof envSchema>

export function parseEnv(source: Record<string, string | undefined>): Env {
	const result = envSchema.safeParse(source)
	if (!result.success) {
		throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`)
	}
	return result.data
}

let cached: Env | undefined
function load(): Env {
	return (cached ??= parseEnv(process.env))
}

export const env: Env = {
	get APP_SECRET() {
		return load().APP_SECRET
	},
	get DATABASE_URL() {
		return load().DATABASE_URL
	},
	get TALQO_CHAT_DAILY_MESSAGE_LIMIT() {
		return load().TALQO_CHAT_DAILY_MESSAGE_LIMIT
	},
	get TALQO_ANALYSIS_MAX_CONVERSATIONS() {
		return load().TALQO_ANALYSIS_MAX_CONVERSATIONS
	},
	get TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP() {
		return load().TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP
	},
	get TALQO_TRUSTED_PROXY_CIDRS() {
		return load().TALQO_TRUSTED_PROXY_CIDRS
	},
	get TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH() {
		return load().TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH
	},
	get TALQO_CHAT_MAX_INPUT_CHARACTERS() {
		return load().TALQO_CHAT_MAX_INPUT_CHARACTERS
	},
	get TALQO_CHAT_MAX_OUTPUT_TOKENS() {
		return load().TALQO_CHAT_MAX_OUTPUT_TOKENS
	},
	get TALQO_CHAT_GENERATION_TIMEOUT_SECONDS() {
		return load().TALQO_CHAT_GENERATION_TIMEOUT_SECONDS
	},
	get TALQO_API_PORT() {
		return load().TALQO_API_PORT
	},
	get TALQO_SERVE_STATIC() {
		return load().TALQO_SERVE_STATIC
	},
	get TALQO_MCP_ALLOW_STDIO() {
		return load().TALQO_MCP_ALLOW_STDIO
	},
	get TALQO_UPLOAD_DIR() {
		return load().TALQO_UPLOAD_DIR
	},
	get TALQO_WEB_DIST() {
		return load().TALQO_WEB_DIST
	},
	get TALQO_WIDGET_DIST() {
		return load().TALQO_WIDGET_DIST
	},
	get TALQO_DOCLING_URL() {
		return load().TALQO_DOCLING_URL
	},
	get TALQO_ALLOW_LOOPBACK_CRAWLING() {
		return load().TALQO_ALLOW_LOOPBACK_CRAWLING
	},
	get NODE_ENV() {
		return load().NODE_ENV
	},
}
