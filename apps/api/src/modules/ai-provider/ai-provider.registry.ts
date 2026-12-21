export const AI_PROVIDER_ROLES = ["text", "embedding"] as const
export const DEFAULT_CONCURRENCY_LIMIT = 10
// PostgreSQL `integer` upper bound; JavaScript has no named int32 maximum.
export const MAX_CONCURRENCY_LIMIT = 2_147_483_647
export type AiProviderRole = (typeof AI_PROVIDER_ROLES)[number]

export const AI_PROVIDER_IDS = [
	"openai",
	"anthropic",
	"google",
	"mistral",
	"azure",
	"amazon-bedrock",
	"opencode-go",
	"openai-compatible",
] as const
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number]

export const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1"

export const AUTH_MODES = ["static", "deployment-identity"] as const
export type AuthMode = (typeof AUTH_MODES)[number]

type SettingField = "baseURL" | "project" | "apiVersion" | "region"
type CredentialField = "apiKey" | "accessKeyId" | "secretAccessKey" | "sessionToken"

export type ProviderDefinition = {
	authModes: ReadonlyArray<AuthMode>
	credentialFields: ReadonlyArray<CredentialField>
	discovery: boolean
	id: AiProviderId
	requiredCredentialFields: ReadonlyArray<CredentialField>
	requiredSettingFields: ReadonlyArray<SettingField>
	roles: ReadonlyArray<AiProviderRole>
	settingFields: ReadonlyArray<SettingField>
}

export const PROVIDER_DEFINITIONS = [
	{
		id: "openai",
		roles: ["text", "embedding"],
		authModes: ["static"],
		settingFields: ["project"],
		credentialFields: ["apiKey"],
		requiredSettingFields: [],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
	{
		id: "anthropic",
		roles: ["text"],
		authModes: ["static"],
		settingFields: [],
		credentialFields: ["apiKey"],
		requiredSettingFields: [],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
	{
		id: "google",
		roles: ["text", "embedding"],
		authModes: ["static"],
		settingFields: [],
		credentialFields: ["apiKey"],
		requiredSettingFields: [],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
	{
		id: "mistral",
		roles: ["text", "embedding"],
		authModes: ["static"],
		settingFields: ["baseURL"],
		credentialFields: ["apiKey"],
		requiredSettingFields: [],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
	{
		id: "azure",
		roles: ["text", "embedding"],
		authModes: ["static", "deployment-identity"],
		settingFields: ["baseURL", "apiVersion"],
		credentialFields: ["apiKey"],
		requiredSettingFields: ["baseURL"],
		requiredCredentialFields: ["apiKey"],
		discovery: false,
	},
	{
		id: "amazon-bedrock",
		roles: ["text", "embedding"],
		authModes: ["static", "deployment-identity"],
		settingFields: ["region"],
		credentialFields: ["accessKeyId", "secretAccessKey", "sessionToken"],
		requiredSettingFields: ["region"],
		requiredCredentialFields: ["accessKeyId", "secretAccessKey"],
		discovery: false,
	},
	{
		id: "opencode-go",
		roles: ["text", "embedding"],
		authModes: ["static"],
		settingFields: [],
		credentialFields: ["apiKey"],
		requiredSettingFields: [],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
	{
		id: "openai-compatible",
		roles: ["text", "embedding"],
		authModes: ["static"],
		settingFields: ["baseURL"],
		credentialFields: ["apiKey"],
		requiredSettingFields: ["baseURL"],
		requiredCredentialFields: ["apiKey"],
		discovery: true,
	},
] as const satisfies ReadonlyArray<ProviderDefinition>

export function getProviderDefinition(id: string): ProviderDefinition {
	const provider = PROVIDER_DEFINITIONS.find((definition) => definition.id === id)
	if (!provider) throw new Error(`Unsupported AI provider: ${id}`)
	return provider
}
