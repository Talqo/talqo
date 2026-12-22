import type { GetAnalysisItems200 } from "@/api/generated/models/analysis/getAnalysisItems200.zod"

import {
	getGetAnalysisItemsQueryKey,
	useGetAnalysisEvidence,
	useGetAnalysisItems,
} from "@/api/generated/analysis/analysis"
import { PagePagination } from "@/components/page-pagination"
import { ProblemAlert } from "@/components/problem-alert"
import { Badge } from "@talqo/ui/components/badge"
import { Button } from "@talqo/ui/components/button"
import { Skeleton } from "@talqo/ui/components/skeleton"
import { Link } from "@tanstack/react-router"
import { ChevronDown, ChevronRight } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

type Item = GetAnalysisItems200["items"][number]
type ReturnState = { expanded: Array<string>; more: Array<string>; focusLink?: string }
const returnStates = new Map<string, ReturnState>()
function toggle(set: Set<string>, id: string) {
	const next = new Set(set)
	if (next.has(id)) next.delete(id)
	else next.add(id)
	return next
}
function useDisclosures(key: string) {
	const [disclosures, setDisclosures] = useState<Record<string, ReturnState>>({})
	const state = disclosures[key] ?? returnStates.get(key) ?? { expanded: [], more: [] }
	const expanded = new Set(state.expanded)
	const more = new Set(state.more)
	function update(change: Partial<ReturnState>) {
		setDisclosures((current) => ({ ...current, [key]: { ...state, ...change } }))
	}
	return {
		state,
		expanded,
		more,
		onExpand: (id: string) => update({ expanded: [...toggle(expanded, id)] }),
		onMore: (id: string) => update({ more: [...toggle(more, id)] }),
		beforeOpen: (focusLink: string) => returnStates.set(key, { ...state, focusLink }),
		restored: () => update({ focusLink: undefined }),
	}
}
const categoryLabels = {
	no_answer: "analysis.noAnswer",
	unclear_answer: "analysis.unclearAnswer",
	customer_request: "analysis.customerRequest",
} as const
function AnalysisEmpty({
	page,
	kind,
	onFirstPage,
}: {
	page: number
	kind: "finding" | "question"
	onFirstPage: () => void
}) {
	const { t } = useTranslation()
	if (page > 1)
		return (
			<div className="flex flex-wrap items-center gap-3 text-sm">
				<p className="text-muted-foreground">{t("analysis.pageEmptyDescription")}</p>
				<Button variant="outline" size="sm" onClick={onFirstPage}>
					{t("analysis.firstPage")}
				</Button>
			</div>
		)
	return (
		<p className="text-muted-foreground text-sm">
			{kind === "finding" ? t("analysis.noFindings") : t("analysis.noQuestions")}
		</p>
	)
}

function Evidence({
	reportId,
	itemId,
	more,
	onMore,
	beforeOpen,
	focusLink,
	restored,
}: {
	reportId: string
	itemId: string
	more: boolean
	onMore: () => void
	beforeOpen: (linkId: string) => void
	focusLink?: string
	restored: () => void
}) {
	const { t } = useTranslation()
	const query = useGetAnalysisEvidence(reportId, itemId)
	const examples = query.data?.data.examples
	useEffect(() => {
		if (!focusLink || !examples) return undefined
		const frame = requestAnimationFrame(() => {
			const link = document.getElementById(focusLink)
			if (link) {
				link.focus()
				restored()
			}
		})
		return () => cancelAnimationFrame(frame)
	}, [examples, focusLink, restored])
	if (query.isPending) return <Skeleton className="h-16 w-full" />
	if (!examples) return <ProblemAlert error={query.error} onRetry={() => void query.refetch()} />
	return (
		<div className="space-y-3">
			{examples.slice(0, more ? examples.length : 1).map((example) => {
				const linkId = `analysis-source-${itemId}-${example.conversationId}`
				return (
					<div key={example.conversationId} className="border-border space-y-2 border-l-2 pl-3">
						{example.messages.map((message) => (
							<blockquote key={`${message.messageId}:${message.quote}`} className="space-y-1 text-sm">
								<p className="text-muted-foreground text-xs">
									{message.role === "user" ? t("analysis.customer") : t("analysis.agent")}
								</p>
								<p className="break-words whitespace-pre-wrap">{message.quote}</p>
							</blockquote>
						))}
						<Link
							id={linkId}
							to="/dashboard/conversations/$conversationId"
							params={{ conversationId: example.conversationId }}
							onClick={() => beforeOpen(linkId)}
							className="text-primary text-sm underline underline-offset-4"
						>
							{t("analysis.openConversation")}
						</Link>
					</div>
				)
			})}
			{examples.length > 1 && (
				<Button variant="ghost" size="sm" onClick={onMore}>
					{more ? t("analysis.fewerExamples") : t("analysis.moreExamples")}
				</Button>
			)}
		</div>
	)
}
function AnalysisRow({
	item,
	reportId,
	rank,
	expanded,
	more,
	onExpand,
	onMore,
	beforeOpen,
	focusLink,
	restored,
}: {
	item: Item
	reportId: string
	rank?: number
	expanded: boolean
	more: boolean
	onExpand: () => void
	onMore: () => void
	beforeOpen: (linkId: string) => void
	focusLink?: string
	restored: () => void
}) {
	const { t } = useTranslation()
	const detailId = `analysis-item-${item.id}`
	return (
		<li>
			<button
				type="button"
				onClick={onExpand}
				aria-expanded={expanded}
				aria-controls={detailId}
				className="hover:bg-muted/50 flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left"
			>
				{item.category ? (
					<Badge
						variant={
							item.category === "no_answer"
								? "destructive"
								: item.category === "unclear_answer"
									? "outline"
									: "secondary"
						}
					>
						{t(categoryLabels[item.category])}
					</Badge>
				) : (
					<span className="text-muted-foreground w-6 text-sm tabular-nums">{rank}</span>
				)}
				<span className="min-w-0 flex-1 text-sm font-medium">{item.title}</span>
				<span className="text-muted-foreground shrink-0 text-sm tabular-nums">
					{t("analysis.chatCount", { count: item.chatCount })}
				</span>
				{expanded ? (
					<ChevronDown className="size-4 shrink-0" aria-hidden="true" />
				) : (
					<ChevronRight className="size-4 shrink-0" aria-hidden="true" />
				)}
			</button>
			{expanded && (
				<div id={detailId} className="space-y-3 px-4 pb-4 text-sm">
					<p>{item.explanation}</p>
					{item.advice && <p className="text-muted-foreground">{item.advice}</p>}
					<Evidence
						reportId={reportId}
						itemId={item.id}
						more={more}
						onMore={onMore}
						beforeOpen={beforeOpen}
						focusLink={focusLink}
						restored={restored}
					/>
				</div>
			)}
		</li>
	)
}
function AnalysisList({
	data,
	reportId,
	kind,
	page,
	disclosures,
}: {
	data: GetAnalysisItems200
	reportId: string
	kind: "finding" | "question"
	page: number
	disclosures: ReturnType<typeof useDisclosures>
}) {
	return (
		<ul className="divide-border divide-y rounded-md border">
			{data.items.map((item, index) => (
				<AnalysisRow
					key={item.id}
					item={item}
					reportId={reportId}
					rank={kind === "question" ? (page - 1) * data.pageSize + index + 1 : undefined}
					expanded={disclosures.expanded.has(item.id)}
					more={disclosures.more.has(item.id)}
					onExpand={() => disclosures.onExpand(item.id)}
					onMore={() => disclosures.onMore(item.id)}
					beforeOpen={disclosures.beforeOpen}
					focusLink={
						disclosures.state.focusLink?.startsWith(`analysis-source-${item.id}-`)
							? disclosures.state.focusLink
							: undefined
					}
					restored={disclosures.restored}
				/>
			))}
		</ul>
	)
}
export function AnalysisResults({
	reportId,
	revision,
	kind,
	page,
	onPageChange,
}: {
	reportId: string
	revision: number
	kind: "finding" | "question"
	page: number
	onPageChange: (page: number) => void
}) {
	const { t } = useTranslation()
	const heading = useRef<HTMLHeadingElement>(null)
	const label = kind === "finding" ? t("analysis.findings") : t("analysis.questions")
	const disclosures = useDisclosures(`${reportId}:${revision}:${kind}:${page}`)
	const query = useGetAnalysisItems(
		reportId,
		{ kind, page },
		{ query: { queryKey: [...getGetAnalysisItemsQueryKey(reportId, { kind, page }), revision] } },
	)
	const data = query.data?.data
	const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 1)))
	function goToPage(next: number) {
		onPageChange(next)
		heading.current?.focus()
	}
	return (
		<section className="space-y-3" aria-busy={query.isFetching} aria-labelledby={`analysis-${kind}-heading`}>
			<h2
				id={`analysis-${kind}-heading`}
				ref={heading}
				tabIndex={-1}
				className="rounded-sm text-lg font-semibold outline-none focus-visible:ring-2"
			>
				{label}
			</h2>
			{query.isPending ? (
				<Skeleton className="h-32 w-full" />
			) : !data ? (
				<ProblemAlert error={query.error} onRetry={() => void query.refetch()} />
			) : data.items.length === 0 ? (
				<AnalysisEmpty page={page} kind={kind} onFirstPage={() => goToPage(1)} />
			) : (
				<>
					<AnalysisList data={data} reportId={reportId} kind={kind} page={page} disclosures={disclosures} />
					{pageCount > 1 && <PagePagination page={page} pageCount={pageCount} onPageChange={goToPage} label={label} />}
				</>
			)}
		</section>
	)
}
