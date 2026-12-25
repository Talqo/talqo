import type { ProblemCode } from "@talqo/shared/problem-codes"

type ProblemDefinition = {
	code: ProblemCode
	guidance: string
	meaning: string
	status: string
	title: string
}

export const PROBLEMS = [
	{
		code: "auth-rate-limited",
		title: "Account request limit reached",
		status: "429",
		meaning: "Sign-in or account creation exceeded the request budget or concurrent password operation limit.",
		guidance: "Wait for the Retry-After interval before trying again.",
	},
	{
		code: "admin-deletion-not-allowed",
		title: "Admin deletion not allowed",
		status: "403",
		meaning: "The administrator account cannot be deleted because it would reopen public setup.",
		guidance: "Keep the administrator account. Only non-admin accounts can delete themselves.",
	},
	{
		code: "admin-already-exists",
		title: "Admin already exists",
		status: "409",
		meaning: "Initial setup has already created an administrator.",
		guidance: "Log in instead of repeating setup.",
	},
	{
		code: "agent-file-invalid",
		title: "Invalid agent file",
		status: "400",
		meaning: "The uploaded file or requested file name violates a file constraint.",
		guidance: "Use an allowed file type, size, and name.",
	},
	{
		code: "agent-file-name-taken",
		title: "Agent file name already in use",
		status: "409",
		meaning: "Another file for this agent uses the requested name.",
		guidance: "Choose a unique file name.",
	},
	{
		code: "agent-file-not-found",
		title: "Agent file not found",
		status: "404",
		meaning: "The requested file does not exist for this agent.",
		guidance: "Refresh the file list and use an existing name.",
	},
	{
		code: "agent-file-not-retryable",
		title: "Agent file cannot be retried",
		status: "409",
		meaning: "The file is not in a failed state, so there is nothing to retry.",
		guidance: "Retry only files whose conversion failed.",
	},
	{
		code: "agent-website-duplicate",
		title: "Website already added",
		status: "409",
		meaning: "This agent already has the normalized website or sitemap address.",
		guidance: "Refresh the existing website instead of adding it again.",
	},
	{
		code: "agent-website-invalid",
		title: "Invalid website",
		status: "400",
		meaning: "The website or sitemap address violates the HTTP(S), credential, or length constraint.",
		guidance: "Use a public HTTP(S) website or sitemap address up to 2,048 characters without embedded credentials.",
	},
	{
		code: "agent-website-not-found",
		title: "Website not found",
		status: "404",
		meaning: "The requested website does not exist for this agent.",
		guidance: "Refresh the website list and use an existing website ID.",
	},
	{
		code: "agent-website-not-refreshable",
		title: "Website cannot be refreshed",
		status: "409",
		meaning: "The website is already waiting or processing, so another refresh cannot start.",
		guidance: "Wait for processing to finish, then refresh a ready website or retry a failed one.",
	},
	{
		code: "agent-invalid",
		title: "Invalid agent",
		status: "400",
		meaning: "The agent configuration violates a domain constraint.",
		guidance: "Correct the submitted agent fields.",
	},
	{
		code: "agent-in-use",
		title: "Agent in use",
		status: "409",
		meaning: "One or more embeds still use the requested agent.",
		guidance: "Delete those embeds before deleting the agent.",
	},
	{
		code: "agent-name-taken",
		title: "Agent name already in use",
		status: "409",
		meaning: "Another agent uses the submitted name.",
		guidance: "Choose a unique name.",
	},
	{
		code: "agent-not-found",
		title: "Agent not found",
		status: "404",
		meaning: "The requested agent does not exist.",
		guidance: "Refresh the agent list and use an existing ID.",
	},
	{
		code: "authentication-required",
		title: "Authentication required",
		status: "401",
		meaning: "The request has no valid Talqo session.",
		guidance: "Log in and retry.",
	},
	{
		code: "analysis-not-found",
		title: "Analysis report not found",
		status: "404",
		meaning: "The report or supporting example no longer exists or is outside your agent access.",
		guidance: "Use a saved report for an agent whose conversations you can read.",
	},
	{
		code: "analysis-not-retryable",
		title: "Analysis cannot be retried",
		status: "409",
		meaning: "The report has no retryable saved work, its source capture failed, or its AI configuration changed.",
		guidance: "Start a new analysis with the current configuration.",
	},
	{
		code: "chat-client-address-unavailable",
		title: "Chat client network unavailable",
		status: "400",
		meaning: "Talqo could not derive a trustworthy client network from the connection and configured proxies.",
		guidance: "Correct the trusted proxy configuration and retry.",
	},
	{
		code: "chat-concurrency-limit",
		title: "Chat concurrency limit reached",
		status: "429",
		meaning: "The agent already has the allowed number of active generations for this network.",
		guidance: "Wait for an active response to finish and retry after the indicated delay.",
	},
	{
		code: "chat-context-limit",
		title: "Chat model context limit reached",
		status: "Stream error",
		meaning: "The saved conversation no longer fits the configured model context.",
		guidance: "Start a new conversation.",
	},
	{
		code: "chat-conversation-too-long",
		title: "Chat conversation too long",
		status: "400",
		meaning: "The complete prompt, history, and new message exceed the configured input bound.",
		guidance: "Start a new conversation.",
	},
	{
		code: "chat-daily-allowance-exceeded",
		title: "Chat daily network allowance reached",
		status: "429",
		meaning: "This network has used the daily accepted-question allowance for the agent.",
		guidance: "Retry after the UTC reset time supplied in the response headers.",
	},
	{
		code: "chat-input-incompatible",
		title: "Chat input incompatible with model",
		status: "Stream error",
		meaning: "A fresh prompt and message do not fit the configured model context.",
		guidance: "Shorten the message or correct the agent and model configuration.",
	},
	{
		code: "chat-request-conflict",
		title: "Chat request conflict",
		status: "409",
		meaning: "The request ID was already used with different message text in this session.",
		guidance: "Reuse the original text or send the new text with a new request ID.",
	},
	{
		code: "chat-session-busy",
		title: "Chat session busy",
		status: "429",
		meaning: "This conversation already has an active generation.",
		guidance: "Wait for or cancel the active generation before sending another message.",
	},
	{
		code: "chat-session-unauthorized",
		title: "Chat session unauthorized",
		status: "401",
		meaning: "The bearer credential is missing, invalid, or revoked by an embed lifecycle change.",
		guidance: "Use the private credential issued for this conversation.",
	},
	{
		code: "configuration-conflict",
		title: "Configuration conflict",
		status: "409",
		meaning: "The AI provider configuration changed since it was read.",
		guidance: "Reload the configuration and retry the change.",
	},
	{
		code: "conversation-not-found",
		title: "Conversation not found",
		status: "404",
		meaning: "The conversation does not exist, or its agent was deleted.",
		guidance: "Go back to the conversation list and open one from there.",
	},
	{
		code: "current-password-incorrect",
		title: "Current password incorrect",
		status: "400",
		meaning: "The supplied current password is incorrect.",
		guidance: "Enter the current account password.",
	},
	{
		code: "default-role-delete-not-allowed",
		title: "Default role cannot be deleted",
		status: "409",
		meaning: "The role preselected for invitations cannot be deleted, even after renaming.",
		guidance: "Edit its name or permissions, or deselect it when inviting a member.",
	},
	{
		code: "internal-server-error",
		title: "Internal server error",
		status: "500",
		meaning: "Talqo encountered an unexpected server error.",
		guidance: "Retry later and inspect server logs if it persists.",
	},
	{
		code: "invalid-ai-provider-configuration",
		title: "Invalid AI provider configuration",
		status: "400",
		meaning: "The provider settings or credentials are incomplete or incompatible.",
		guidance: "Correct the provider configuration.",
	},
	{
		code: "invalid-credentials",
		title: "Invalid credentials",
		status: "401",
		meaning: "The Talqo username or password is incorrect.",
		guidance: "Check the credentials and retry.",
	},
	{
		code: "invalid-invitation",
		title: "Invalid invitation",
		status: "409",
		meaning: "The invitation is invalid, expired, or already used.",
		guidance: "Request a new invitation.",
	},
	{
		code: "duplicate-mcp-server-name",
		title: "Connection name already used",
		status: "409",
		meaning: "This agent already has a connection with that name.",
		guidance: "Pick a different name; names only need to be unique within one agent.",
	},
	{
		code: "invalid-mcp-server-name",
		title: "Connection name not accepted",
		status: "400",
		meaning: "The connection name is empty, too long, or contains characters outside printable ASCII.",
		guidance: "Use a short name with printable ASCII characters.",
	},
	{
		code: "invalid-mcp-server-url",
		title: "Connection details not accepted",
		status: "400",
		meaning: "The address, command, or header name is not usable for the selected type.",
		guidance: "Check the address starts with http or https, and that no reserved header is used.",
	},
	{
		code: "mcp-server-not-found",
		title: "Connection not found",
		status: "404",
		meaning: "This connection no longer belongs to the agent.",
		guidance: "Refresh the list; it may have been deleted in another tab.",
	},
	{
		code: "mcp-stdio-disabled",
		title: "Command-run connections disabled",
		status: "403",
		meaning: "This deployment does not allow stdio MCP connections, which run commands on the API host.",
		guidance: "Use an HTTP connection instead, or ask the hosting operator about TALQO_MCP_ALLOW_STDIO.",
	},

	{
		code: "invalid-request",
		title: "Invalid request",
		status: "400",
		meaning: "The request does not satisfy the endpoint contract.",
		guidance: "Correct the request using the OpenAPI schema.",
	},
	{
		code: "malformed-json",
		title: "Malformed JSON",
		status: "400",
		meaning: "The request body is not valid JSON.",
		guidance: "Send a syntactically valid JSON body.",
	},
	{
		code: "model-discovery-unsupported",
		title: "Model discovery unsupported",
		status: "502",
		meaning: "The selected provider configuration cannot discover models.",
		guidance: "Enter a model manually or change the provider configuration.",
	},
	{
		code: "password-change-not-required",
		title: "Password change not required",
		status: "409",
		meaning: "The account is not awaiting a forced password change.",
		guidance: "Use the normal account password flow.",
	},
	{
		code: "password-change-required",
		title: "Password change required",
		status: "403",
		meaning: "The account must change its password before other API operations.",
		guidance: "Complete the forced password change.",
	},
	{
		code: "payload-too-large",
		title: "Payload too large",
		status: "413",
		meaning: "The request body exceeds Talqo's transport limit.",
		guidance: "Reduce the request body size and retry.",
	},
	{
		code: "permission-denied",
		title: "Permission denied",
		status: "403",
		meaning: "The account lacks the permission required by the operation.",
		guidance: "Ask an administrator to grant access.",
	},
	{
		code: "permission-exceeds-own",
		title: "Permission not held",
		status: "403",
		meaning: "The operation would give, remove, or affect access that the account does not hold itself.",
		guidance: "Ask an operator who holds that access to make the change.",
	},
	{
		code: "provider-credentials-rejected",
		title: "Provider credentials rejected",
		status: "400",
		meaning: "The external AI provider rejected the credentials.",
		guidance: "Correct the provider credentials.",
	},
	{
		code: "provider-error",
		title: "Provider error",
		status: "502",
		meaning: "The external AI provider returned an unusable response.",
		guidance: "Verify provider settings or retry later.",
	},
	{
		code: "provider-rate-limited",
		title: "Provider rate limited",
		status: "429",
		meaning: "The external AI provider rate limit was reached.",
		guidance: "Wait before retrying.",
	},
	{
		code: "provider-unreachable",
		title: "Provider unreachable",
		status: "502",
		meaning: "Talqo could not reach the external AI provider.",
		guidance: "Verify network and provider endpoint settings.",
	},
	{
		code: "request-failed",
		title: "Request failed",
		status: "Varies",
		meaning: "A response-carrying error had no recognized Talqo problem body.",
		guidance: "Use the HTTP status and retry or correct the request.",
	},
	{
		code: "role-name-taken",
		title: "Role name taken",
		status: "409",
		meaning: "Another role already uses this name, ignoring letter case.",
		guidance: "Choose a different role name.",
	},
	{
		code: "role-not-found",
		title: "Role not found",
		status: "404",
		meaning: "The requested role does not exist.",
		guidance: "Reload the role list and select an existing role.",
	},
	{
		code: "route-not-found",
		title: "Route not found",
		status: "404",
		meaning: "The requested API route does not exist.",
		guidance: "Correct the method or URL using the OpenAPI contract.",
	},
	{
		code: "self-delete-not-allowed",
		title: "Self delete not allowed",
		status: "400",
		meaning: "An operator attempted to use the user-delete flow on their own account.",
		guidance: "Non-admin accounts can delete themselves through DELETE /api/me. The admin account cannot be deleted.",
	},
	{
		code: "self-password-reset-not-allowed",
		title: "Self password reset not allowed",
		status: "400",
		meaning: "An operator attempted to use the user-reset flow on their own account.",
		guidance: "Use account settings to change the current account password.",
	},
	{
		code: "user-not-found",
		title: "User not found",
		status: "404",
		meaning: "The requested user does not exist.",
		guidance: "Refresh the user list and use an existing ID.",
	},
	{
		code: "embed-disabled",
		title: "Embed disabled",
		status: "403",
		meaning: "The requested embed exists but is disabled.",
		guidance: "Enable the embed before using it for chat.",
	},
	{
		code: "embed-not-found",
		title: "Embed not found",
		status: "404",
		meaning: "The requested embed does not exist.",
		guidance: "Refresh the embed list and use an existing ID or token.",
	},
	{
		code: "username-taken",
		title: "Username already in use",
		status: "409",
		meaning: "Another account uses the submitted username.",
		guidance: "Choose a unique username.",
	},
] satisfies ReadonlyArray<ProblemDefinition>

export function renderProblemsMarkdown(): string {
	const sections = PROBLEMS.map(
		(problem) =>
			`## ${problem.title}\n\n\`${problem.status}\` · \`${problem.code}\`\n\n${problem.meaning}\n\n**Fix:** ${problem.guidance}`,
	)

	return `# API problem types

Talqo API errors use RFC 9457 problem details. The type URI is the primary identifier; the code is a stable localization key. Append a code to /problems# to get its type URI.

${sections.join("\n\n")}
`
}

type UndocumentedCode = Exclude<ProblemCode, (typeof PROBLEMS)[number]["code"]>

// Every problem code the API can emit needs a docs entry. This fails typecheck
// (instead of a test) when a code is added without documenting it.
type AssertTrue<T extends true> = T
type _AllCodesDocumented = AssertTrue<UndocumentedCode extends never ? true : ["missing docs for:", UndocumentedCode]>
