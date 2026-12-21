import {
	getGetAnalysisItemsQueryKey,
	getGetAnalysisReportQueryKey,
	getGetAnalysisReportsQueryKey,
	useCancelAnalysisReport,
	useCreateAnalysisReport,
	useRetryAnalysisReport,
} from "@/api/generated/analysis/analysis"
import { useQueryClient } from "@tanstack/react-query"

export function useAnalysisRun() {
	const client = useQueryClient()
	const refresh = (report: { id: string; agentId: string }) =>
		Promise.all([
			client.invalidateQueries({ queryKey: getGetAnalysisReportsQueryKey(report.agentId) }),
			client.invalidateQueries({ queryKey: getGetAnalysisReportQueryKey(report.id) }),
			client.invalidateQueries({ queryKey: getGetAnalysisItemsQueryKey(report.id) }),
		])
	const create = useCreateAnalysisReport({ mutation: { onSuccess: ({ data }) => refresh(data.report) } })
	const cancel = useCancelAnalysisReport({ mutation: { onSuccess: ({ data }) => refresh(data.report) } })
	const retry = useRetryAnalysisReport({ mutation: { onSuccess: ({ data }) => refresh(data.report) } })
	return {
		create,
		cancel,
		retry,
		pending: create.isPending || cancel.isPending || retry.isPending,
		error: create.error ?? cancel.error ?? retry.error,
	}
}
