import { cn } from "@talqo/ui/lib/utils"
import { Plug } from "lucide-react"

import type { AiProviderId } from "./types.ts"

import amazonwebservicesLogo from "./logos/amazonwebservices.svg"
import anthropicLogo from "./logos/anthropic.svg"
import googlegeminiLogo from "./logos/googlegemini.svg"
import microsoftazureLogo from "./logos/microsoftazure.svg"
import mistralaiLogo from "./logos/mistralai.svg"
import openaiLogo from "./logos/openai.svg"
import opencodeLogo from "./logos/opencode.svg"

const LOGOS: Record<Exclude<AiProviderId, "openai-compatible">, string> = {
	openai: openaiLogo,
	anthropic: anthropicLogo,
	google: googlegeminiLogo,
	mistral: mistralaiLogo,
	azure: microsoftazureLogo,
	"amazon-bedrock": amazonwebservicesLogo,
	"opencode-go": opencodeLogo,
}

export const providerLabelKeys = {
	openai: "aiConfiguration.providers.openai",
	anthropic: "aiConfiguration.providers.anthropic",
	google: "aiConfiguration.providers.google",
	mistral: "aiConfiguration.providers.mistral",
	azure: "aiConfiguration.providers.azure",
	"amazon-bedrock": "aiConfiguration.providers.amazonBedrock",
	"openai-compatible": "aiConfiguration.providers.openaiCompatible",
	"opencode-go": "aiConfiguration.providers.opencodeGo",
} as const

export function ProviderBrand({ providerId, className }: { providerId: AiProviderId; className?: string }) {
	if (providerId === "openai-compatible") {
		return (
			<span
				aria-hidden
				className={cn(
					"bg-muted text-muted-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-md",
					className,
				)}
			>
				<Plug className="size-3" />
			</span>
		)
	}
	const logo = LOGOS[providerId]
	return (
		<span
			className={cn(
				"border-border inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-white p-0.5 shadow-xs",
				className,
			)}
		>
			<img src={logo} alt="" className="max-h-full max-w-full object-contain" />
		</span>
	)
}
