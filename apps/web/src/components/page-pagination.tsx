import { Button } from "@talqo/ui/components/button"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useTranslation } from "react-i18next"

export function PagePagination({
	page,
	pageCount,
	onPageChange,
	label,
}: {
	page: number
	pageCount: number
	onPageChange: (page: number) => void
	label?: string
}) {
	const { t } = useTranslation()
	return (
		<nav aria-label={label ?? t("conversations.pagination")} className="flex items-center justify-between gap-2">
			<Button variant="outline" onClick={() => onPageChange(page - 1)} disabled={page <= 1}>
				<ChevronLeft className="size-4" aria-hidden="true" />
				{t("conversations.previousPage")}
			</Button>
			<span className="text-muted-foreground text-sm">{t("conversations.pageOf", { page, pages: pageCount })}</span>
			<Button variant="outline" onClick={() => onPageChange(page + 1)} disabled={page >= pageCount}>
				{t("conversations.nextPage")}
				<ChevronRight className="size-4" aria-hidden="true" />
			</Button>
		</nav>
	)
}
