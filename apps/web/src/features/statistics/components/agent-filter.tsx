import { Button } from "@talqo/ui/components/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@talqo/ui/components/select"
import { useTranslation } from "react-i18next"

import type { AgentLine } from "./stats-charts"

import { usePreserveScrollOnOpen } from "./use-preserve-scroll-on-open"

export function AgentFilter({
	agentLines,
	selectedIds,
	onChange,
	multiple = true,
}: {
	agentLines: Array<AgentLine>
	selectedIds: Array<string>
	onChange: (ids: Array<string>) => void
	multiple?: boolean
}) {
	const { t } = useTranslation()
	const label = multiple ? t("dashboard.agentsLabel") : t("dashboard.agentLabel")
	const { capturePreOpenScroll, onOpenChange } = usePreserveScrollOnOpen()
	const selectedAgent = selectedIds.length === 1 ? agentLines.find((agent) => agent.id === selectedIds[0]) : undefined
	return (
		<div className="flex items-center gap-2">
			<span className="text-muted-foreground text-sm font-medium">{label}</span>
			{/* Non-modal so opening the popup never scroll-locks the page behind it. */}
			<Select
				multiple={multiple}
				modal={false}
				value={multiple ? selectedIds : (selectedIds[0] ?? null)}
				onValueChange={(nextIds) => onChange(Array.isArray(nextIds) ? nextIds : nextIds ? [nextIds] : [])}
				onOpenChange={onOpenChange}
			>
				<SelectTrigger
					size="sm"
					aria-label={label}
					className="min-w-40"
					onPointerDownCapture={capturePreOpenScroll}
					onKeyDownCapture={capturePreOpenScroll}
				>
					<SelectValue>
						{selectedAgent ? (
							<>
								<span
									className="size-2 shrink-0 self-center rounded-full"
									style={{ background: selectedAgent.color }}
								/>
								{selectedAgent.name}
							</>
						) : (
							t("dashboard.agentsSelected", {
								selected: selectedIds.length,
								total: agentLines.length,
								count: agentLines.length,
							})
						)}
					</SelectValue>
				</SelectTrigger>
				<SelectContent
					align="start"
					className="w-auto max-w-72 min-w-(--anchor-width)"
					header={
						multiple && (
							// Outside the option list (role="listbox"), so Tab reaches these buttons in
							// normal DOM order; arrow keys keep navigating only the options below.
							<div className="bg-popover sticky top-0 z-10 flex gap-1 p-1">
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="flex-1"
									onClick={() => onChange(agentLines.map((line) => line.id))}
									disabled={selectedIds.length === agentLines.length}
								>
									{t("dashboard.selectAll")}
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="flex-1"
									onClick={() => onChange([])}
									disabled={selectedIds.length === 0}
								>
									{t("dashboard.deselectAll")}
								</Button>
							</div>
						)
					}
				>
					{agentLines.map((line) => (
						<SelectItem key={line.id} value={line.id}>
							<span className="size-2 shrink-0 self-center rounded-full" style={{ background: line.color }} />
							{line.name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	)
}
