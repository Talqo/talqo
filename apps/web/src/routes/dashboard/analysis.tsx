import { AnalysisPage } from "@/features/analysis/analysis-page"
import { parseAnalysisSearch } from "@/features/analysis/analysis-search"
import { requirePermission } from "@/features/permissions/require-permission"
import { createFileRoute } from "@tanstack/react-router"

export const Route = createFileRoute("/dashboard/analysis")({
	validateSearch: parseAnalysisSearch,
	beforeLoad: requirePermission("conversations:read"),
	component: AnalysisRoute,
})
function AnalysisRoute() {
	const navigate = Route.useNavigate()
	return (
		<AnalysisPage
			search={Route.useSearch()}
			onSearchChange={(search, options) => void navigate({ search, resetScroll: false, ...options })}
		/>
	)
}
