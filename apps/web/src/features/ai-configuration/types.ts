import type { GetAiProviderConfiguration200 } from "@/api/generated/models/ai-providers/getAiProviderConfiguration200.zod.ts"
import type { ListAiProviderConnections200 } from "@/api/generated/models/ai-providers/listAiProviderConnections200.zod.ts"
import type { ListAiProviders200 } from "@/api/generated/models/ai-providers/listAiProviders200.zod.ts"
import type { SaveAiProviderConfigurationBody } from "@/api/generated/models/ai-providers/saveAiProviderConfigurationBody.zod.ts"

export type AiProviderConfiguration = GetAiProviderConfiguration200
export type ProviderMetadata = ListAiProviders200["providers"][number]
export type AiProviderId = ProviderMetadata["id"]
export type ProviderConnection = ListAiProviderConnections200["connections"][number]
export type ModelDraft = Omit<SaveAiProviderConfigurationBody, "expectedRevision">
export type Selection = ModelDraft["text"]
