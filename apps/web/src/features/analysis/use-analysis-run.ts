import {
	useCancelAnalysisReport,
	useCreateAnalysisReport,
	useRetryAnalysisReport,
} from "@/api/generated/analysis/analysis"
import { useQueryClient } from "@tanstack/react-query"

export function useAnalysisRun() {
	const client = useQueryClient()
	const refresh = () =>
		client.invalidateQueries({
			predicate: ({ queryKey }) => typeof queryKey[0] === "string" && queryKey[0].startsWith("/api/analysis/"),
		})
	const create = useCreateAnalysisReport({ mutation: { onSuccess: refresh } })
	const cancel = useCancelAnalysisReport({ mutation: { onSuccess: refresh } })
	const retry = useRetryAnalysisReport({ mutation: { onSuccess: refresh } })
	return {
		create,
		cancel,
		retry,
		pending: create.isPending || cancel.isPending || retry.isPending,
		error: create.error ?? cancel.error ?? retry.error,
	}
}
