import { isSvgDocument, svgDataUrl, WIDGET_ICON_MAX_BYTES, WIDGET_ICON_MAX_KB } from "@talqo/shared/widget-icon"
import logoUrl from "@talqo/ui/assets/logo.svg"
import { Button } from "@talqo/ui/components/button"
import { Upload } from "lucide-react"
import { useRef } from "react"
import { useTranslation } from "react-i18next"

type EmbedIconFieldProps = {
	canManage: boolean
	error?: string
	onChange: (icon: string | null) => void
	onError: (message: string) => void
	value: string | null
}

/** Stages the icon markup in the appearance form; saving the form stores it with the rest. */
export function EmbedIconField({ canManage, error, onChange, onError, value }: EmbedIconFieldProps) {
	const { t } = useTranslation()
	const inputRef = useRef<HTMLInputElement>(null)
	const latestPick = useRef(0)

	async function readIcon(file: File): Promise<string> {
		if (file.size > WIDGET_ICON_MAX_BYTES) throw new Error(t("embedSetup.iconTooLarge", { maxKB: WIDGET_ICON_MAX_KB }))
		const markup = await file.text().catch(() => {
			throw new Error(t("embedSetup.iconUnreadable"))
		})
		if (!isSvgDocument(markup)) throw new Error(t("embedSetup.iconInvalid"))
		return markup
	}

	async function pick(file: File | undefined) {
		if (inputRef.current) inputRef.current.value = ""
		if (!file) return
		const pickId = ++latestPick.current
		try {
			const markup = await readIcon(file)
			if (pickId === latestPick.current) onChange(markup)
		} catch (failure) {
			if (pickId === latestPick.current) onError((failure as Error).message)
		}
	}

	return (
		<div className="space-y-2">
			<p className="text-sm font-medium">{t("embedSetup.icon")}</p>
			<div className="flex flex-wrap items-center gap-3">
				<div className="bg-muted flex size-12 shrink-0 items-center justify-center rounded-full border">
					{/* <img> only: an inlined operator SVG could run script in the dashboard. */}
					<img
						src={value ? svgDataUrl(value) : logoUrl}
						alt={value ? t("embedSetup.iconCustomAlt") : t("embedSetup.iconDefaultAlt")}
						className="size-7 object-contain"
					/>
				</div>
				{canManage && (
					<>
						<input
							ref={inputRef}
							type="file"
							accept=".svg,image/svg+xml"
							hidden
							onChange={(event) => void pick(event.target.files?.[0])}
						/>
						<Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
							<Upload className="size-4" />
							{t("embedSetup.iconUpload")}
						</Button>
						{value && (
							<Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
								{t("embedSetup.iconReset")}
							</Button>
						)}
					</>
				)}
			</div>
			{canManage && (
				<p className="text-muted-foreground text-xs">{t("embedSetup.iconHelp", { maxKB: WIDGET_ICON_MAX_KB })}</p>
			)}
			{error && (
				<p role="alert" className="text-destructive text-xs">
					{error}
				</p>
			)}
		</div>
	)
}
