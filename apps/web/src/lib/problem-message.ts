import { ProblemDetails as problemDetailsSchema } from "@/api/generated/models/problemDetails.zod.ts"

type ProblemDetails = ReturnType<(typeof problemDetailsSchema)["parse"]>
type ProblemCode = ProblemDetails["code"]
type Translate = (key: string) => string

const PROBLEM_PROPERTY_COUNT = 2

// Deliberately not exhaustive: public-chat codes never surface in the dashboard and fall back.
const PROBLEM_TRANSLATORS: Partial<Record<ProblemCode, (translate: Translate) => string>> = {
	"admin-already-exists": (t) => t("problems.admin-already-exists"),
	"admin-deletion-not-allowed": (t) => t("problems.admin-deletion-not-allowed"),
	"agent-file-invalid": (t) => t("problems.agent-file-invalid"),
	"agent-file-name-taken": (t) => t("problems.agent-file-name-taken"),
	"agent-file-not-found": (t) => t("problems.agent-file-not-found"),
	"agent-file-not-retryable": (t) => t("problems.agent-file-not-retryable"),
	"agent-website-duplicate": (t) => t("problems.agent-website-duplicate"),
	"agent-website-invalid": (t) => t("problems.agent-website-invalid"),
	"agent-website-not-found": (t) => t("problems.agent-website-not-found"),
	"agent-website-not-refreshable": (t) => t("problems.agent-website-not-refreshable"),
	"agent-invalid": (t) => t("problems.agent-invalid"),
	"agent-in-use": (t) => t("problems.agent-in-use"),
	"agent-name-taken": (t) => t("problems.agent-name-taken"),
	"agent-not-found": (t) => t("problems.agent-not-found"),
	"analysis-not-found": (t) => t("problems.analysis-not-found"),
	"analysis-not-retryable": (t) => t("problems.analysis-not-retryable"),
	"authentication-required": (t) => t("problems.authentication-required"),
	"auth-rate-limited": (t) => t("problems.auth-rate-limited"),
	"configuration-conflict": (t) => t("problems.configuration-conflict"),
	"conversation-not-found": (t) => t("problems.conversation-not-found"),
	"current-password-incorrect": (t) => t("problems.current-password-incorrect"),
	"default-role-delete-not-allowed": (t) => t("problems.default-role-delete-not-allowed"),
	"embed-not-found": (t) => t("problems.embed-not-found"),
	"internal-server-error": (t) => t("problems.internal-server-error"),
	"invalid-ai-provider-configuration": (t) => t("problems.invalid-ai-provider-configuration"),
	"invalid-credentials": (t) => t("problems.invalid-credentials"),
	"invalid-invitation": (t) => t("problems.invalid-invitation"),
	"invalid-request": (t) => t("problems.invalid-request"),
	"malformed-json": (t) => t("problems.malformed-json"),
	"mcp-server-not-found": (t) => t("problems.mcp-server-not-found"),
	"mcp-stdio-disabled": (t) => t("problems.mcp-stdio-disabled"),
	"model-discovery-unsupported": (t) => t("problems.model-discovery-unsupported"),
	"password-change-not-required": (t) => t("problems.password-change-not-required"),
	"password-change-required": (t) => t("problems.password-change-required"),
	"payload-too-large": (t) => t("problems.payload-too-large"),
	"permission-denied": (t) => t("problems.permission-denied"),
	"permission-exceeds-own": (t) => t("problems.permission-exceeds-own"),
	"provider-credentials-rejected": (t) => t("problems.provider-credentials-rejected"),
	"provider-error": (t) => t("problems.provider-error"),
	"provider-rate-limited": (t) => t("problems.provider-rate-limited"),
	"provider-unreachable": (t) => t("problems.provider-unreachable"),
	"request-failed": (t) => t("problems.request-failed"),
	"role-name-taken": (t) => t("problems.role-name-taken"),
	"role-not-found": (t) => t("problems.role-not-found"),
	"route-not-found": (t) => t("problems.route-not-found"),
	"self-delete-not-allowed": (t) => t("problems.self-delete-not-allowed"),
	"self-password-reset-not-allowed": (t) => t("problems.self-password-reset-not-allowed"),
	"user-not-found": (t) => t("problems.user-not-found"),
	"username-taken": (t) => t("problems.username-taken"),
}

function isExactProblem(value: unknown): value is ProblemDetails {
	if (typeof value !== "object" || value === null) return false
	if (Object.keys(value).length !== PROBLEM_PROPERTY_COUNT) return false
	return problemDetailsSchema.safeParse(value).success
}

export function getProblemMessage(error: unknown, translate: Translate, fallback: string): string {
	const info = (error as { info?: unknown } | null)?.info
	if (!isExactProblem(info)) return fallback
	return PROBLEM_TRANSLATORS[info.code]?.(translate) ?? fallback
}
