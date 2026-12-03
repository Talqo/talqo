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

type BrandAsset = { ownTile?: boolean; src: string }

const LOGOS: Record<AiProviderId, BrandAsset | undefined> = {
	openai: { src: openaiLogo },
	anthropic: { src: anthropicLogo },
	google: { src: googlegeminiLogo },
	mistral: { src: mistralaiLogo },
	azure: { src: microsoftazureLogo },
	"amazon-bedrock": { src: amazonwebservicesLogo },
	"opencode-go": { ownTile: true, src: opencodeLogo },
	"openai-compatible": undefined,
}

export const providerLabelKeys = {
	openai: "aiConfiguration.providers.openai",
	anthropic: "aiConfiguration.providers.anthropic",
	google: "aiConfiguration.providers.google",
	mistral: "aiConfiguration.providers.mistral",
	azure: "aiConfiguration.providers.azure",
	"amazon-bedrock": "aiConfiguration.providers.amazonBedrock",
	"opencode-go": "aiConfiguration.providers.opencodeGo",
	"openai-compatible": "aiConfiguration.providers.openaiCompatible",
} as const

export function ProviderBrand({ providerId, className }: { providerId: AiProviderId; className?: string }) {
	const logo = Object.hasOwn(LOGOS, providerId) ? LOGOS[providerId] : undefined
	if (!logo) {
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
	return (
		<span
			className={cn(
				"inline-flex size-5 shrink-0 items-center justify-center overflow-hidden",
				!logo.ownTile && "border-border rounded-md border bg-white p-0.5 shadow-xs",
				className,
			)}
		>
			<img src={logo.src} alt="" className="max-h-full max-w-full object-contain" />
		</span>
	)
}
