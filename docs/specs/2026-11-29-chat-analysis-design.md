# Chat analysis

## Status and references

Approved for implementation. Live evaluation is authorized with synthetic transcripts using the supplied provider access, with at most two concurrent requests across text and embeddings. Processing real customer transcripts is not authorized by this approval. The grouping evaluation below still applies.

References:

- [Accepted interactive mock](2026-11-29-chat-analysis-mock.html).
- [Architecture](../architecture.md), especially module ownership, agent-scoped access, generated contracts, and frontend workflow ownership.
- [Agent permissions](2026-10-20-agent-permissions-design.md).
- [AI configuration](2026-11-29-ai-configuration-overhaul-design.md), especially small-text inheritance, connection-owned admission, and provider operation ownership.
- Research references: [LLooM](https://github.com/michelle123lam/lloom) for extraction and synthesis, [TopicGPT](https://github.com/chtmp223/topicGPT) for semantic merge verification, and [Graphology Louvain](https://graphology.github.io/standard-library/communities-louvain.html) as a candidate grouping implementation.

The mock is a layout and interaction reference, not a pixel-accurate implementation contract. Use existing app components, design tokens, and interaction patterns wherever possible. If the mock conflicts with the app, prefer app consistency while preserving the layout and behavior described below. Its fictional counts, source-link interception, and prototype state selector are not production requirements.

## Product scope

Add a read-only **Analysis** page to the dashboard. It helps an operator understand common customer questions and evidence-backed problems or requests worth noticing.

Included:

- On-demand analysis for one agent and one existing dashboard period preset.
- Saved reports, report history, observable progress, cancellation, and retry.
- A hybrid pipeline: LLM extraction, embeddings and semantic grouping, database counts, and evidence-grounded synthesis.
- Reuse of compatible completed extraction and embeddings.
- Common questions and findings with supporting conversation links.
- Random sampling above an experimental, deployment-configurable conversation budget.

Excluded:

- Acting on findings, resolving or dismissing findings, agent-setting shortcuts, generated replacement policies or FAQs, and automatic configuration or knowledge-base changes.
- Continuous processing, scheduled reports, cross-report trends, stable topic identities, hierarchies, and exports.
- Tool names, tool statuses, tool arguments, tool results, page context, or other tool-specific data as analysis input.
- A Python sidecar, required external analytics service, general-purpose job framework, algorithm picker, or dashboard sample-size setting.
- Conversation chunking and streaming report content.

Suggested next steps may appear as concise read-only advice within a finding. They are not actions or an improvement-management workflow.

## Dashboard workflow

### Navigation and filters

- Add **Analysis** to dashboard navigation for operators who can read conversations on at least one agent.
- Select exactly one readable agent. Use existing agent discovery rather than fetching agent configuration.
- Reuse dashboard period presets and default: 7 days, 30 days, 6 months, 1 year, and all time; default 30 days. Their underlying values and date boundaries come from the existing dashboard convention.
- Keep agent, period, selected report, and independent list pages in validated URL state. Back, Forward, reload, and shared links must preserve the report being inspected.
- Changing the agent shows its latest saved report or the appropriate empty state. History includes all of that agent's periods. The period is input for the next explicit run; changing it preserves the selected report and its original coverage dates. Changing either control never starts processing.
- **Run analysis** is an explicit, potentially billable action. Prevent duplicate submissions and show existing provider-readiness failures using app conventions.

### Layout and content density

Preserve this reading order:

1. Page heading, then the agent control with **Period** and **Run analysis** grouped to its right. The period applies to the next run. On mobile, stack the run control after the period.
2. Saved-report selector on its own row, across all periods for the selected agent. Use only one-line coverage-date labels, newest reports first.
3. Findings.
4. Common questions.

Use minimal copy. A short heading and one useful description are enough for an empty state; do not stack explanatory paragraphs. Follow the existing `EmptyState` pattern with an icon and **Run analysis** inside the empty-state component. Keep the regular toolbar action visible in that state too, matching the app's persistent-action convention. Both buttons start the same operation and share its pending state. Analysis does not use a floating action button.

Findings appear in one bordered list component. Each collapsed row contains a category badge, short title, distinct-chat count, and expansion affordance. Start collapsed. Expanding reveals a short explanation, any useful read-only advice, and one supporting example with a conversation link. For findings or questions with additional directly supporting examples, offer **More examples** to reveal up to two more from different chats.

Common questions appear as a separate ranked list with a question label, distinct-chat count, and expansion affordance. Badges versus question ranks distinguish the concepts. The same count must have the same label, typography, alignment, and formatting in both lists. Do not show one count as a bar and another as unrelated metadata.

Both lists must support arbitrarily many report items without rendering a wall of text. Paginate independently using the existing **Previous / Page X of Y / Next** pattern, including its placement, disabled states, and focus behavior. Reuse one app-owned pagination implementation with Conversations instead of creating an Analysis-specific version. Show five common questions per page. Findings follow the existing app page-size convention.

### Source navigation and continuity

**Open conversation** links to the existing conversation detail route. Do not build a second transcript renderer or custom conversation dialog. The existing `Transcript` component is reusable, but a modal is not needed in v1.

Preserve analysis URL state so browser Back restores the selected report, list pages, and browsing position. Restore the expanded item and its evidence disclosure when returning from a source conversation, with focus on the source link. Keep this transient state separate from shareable report filters. Short evidence quotations are report content, not a substitute for the full transcript.

### States

| State | Behavior |
| --- | --- |
| First visit or no matching report | Existing empty-state presentation with embedded run CTA, subject to permission. |
| No conversations in period | Explain briefly and leave filters usable. Do not invoke providers. |
| Queued or running | Show a compact status with stage, cancellation, and that the operator may leave the page. Keep the saved report readable. No fabricated ETA or streaming findings. |
| Ready | Show the saved report and its actual date interval in the selector. If an operator is already looking at a report when a new one finishes, offer **View new report** without switching it automatically. |
| Incomplete | Show available findings/questions, a concise processing-error notice, and retry when unfinished work can be retried. |
| Failed before usable report | Show an app-standard error with an appropriate recovery action. Do not invent an empty successful report. |
| Cancelled | Preserve saved work; cancellation is not a successful or complete report. |
| No findings or no questions | Use a short section-level empty state; other sections remain usable. Absence of findings does not prove that conversations went well. |
| Read-only access | Reports and evidence remain readable; run, retry, and cancel controls are absent. |

Use existing loading, error, alert, badge, button, and provider-notice patterns. Keep controls keyboard accessible, label count columns for assistive technology, announce processing-state changes, and preserve usable layout on mobile. Localize UI copy in every app locale.

## Report semantics

### Common questions

A common question represents an equivalent customer need expressed in different ways. It is not a broad subject such as "delivery."

- "How long does shipping take?" and "When should I expect delivery?" may form one group.
- "Can I change my delivery address?" remains separate from delivery-time questions.
- One conversation may contribute to several groups.
- Repeated mentions, clarifications, provider retries, or several needs assigned to the same group count as one conversation in that group.
- Show a question only when it appears in at least two distinct conversations. This minimum does not apply to findings.

Order questions by distinct-conversation count descending with a stable tie-breaker. Every group has a concise label and source-message evidence.

### Findings

A finding states an observed answer gap, unclear answer, customer request, or other supported issue, explains why it matters, and may suggest a next step. Keep collapsed labels short; put explanations behind expansion.

Assign one badge based on the claim and its evidence:

| Badge | Use when |
| --- | --- |
| No answer | The reply leaves a material customer question unanswered. An appropriate refusal or referral is not an answer gap on its own. |
| Unclear answer | The reply addresses the question, but a material part of the answer is ambiguous or contradictory. |
| Customer request | A customer explicitly asks the business to add or change something. Asking whether a service exists is a common question, not evidence that a customer requested its introduction. |

A failed, stopped, or otherwise unfinished reply does not by itself support a finding. The customer's question can still count under Common questions, and a distinct request can still support a finding on its own evidence. Do not create two findings for the same claim or infer broken integrations, unavailable tools, missing knowledge-base content, or business policies from the badge.

Findings can combine supporting observations across conversations or come from a single important observation. Popularity is not an admission requirement. A refusal is not automatically a failure, a support referral is not automatically wrong, and completed generation or customer silence does not establish resolution.

Finding chat counts are computed from distinct linked supporting conversations, not invented by the model or copied wholesale from a related question group. Order by supporting chat count descending with a stable tie-breaker. Retain low-frequency findings.

### Counts and language

The count unit is a distinct analyzed conversation, displayed consistently as **Chats**. It is not a message, extraction item, model-estimated frequency, total website demand, or extrapolated population count. Counts from different rows can overlap and must not be summed as a unique-customer total.

Do not display a sampling badge, sample-size numbers, or "N out of M" coverage in the dashboard, including progress and accessibility-only text. Per-question and per-finding chat counts, item totals, and pagination remain part of the design. Use neutral report wording; never claim every conversation or message in the period was analyzed when sampling occurred. Do not add population percentages or statistical confidence claims. Keep the **Analysis** heading and **Run analysis** label; no provider-cost note is needed on this page.

Generate report text in the creator's dashboard language and persist that language. Other viewers read that same saved text without triggering translation or another provider call. Interface labels follow the viewer's dashboard language. Evidence quotations stay in their original language.

## Selection and extraction reuse

### Period and sampling

The period selects conversations **started** in the requested interval, matching dashboard conversation-count semantics. Analyze their recorded conversation context up to the report's snapshot cutoff, not just messages sent during the interval. Older conversations that resume during the interval are not included.

Resolve the rolling preset into fixed timestamp boundaries when accepting a run. Match statistics: a finite preset starts at UTC midnight `days - 1` days before acceptance; all time has no lower bound. The upper bound is acceptance time, excluding conversations started later. Record the interval and the actual source-snapshot cutoff separately on the report. Use the dashboard's existing UTC day convention rather than introducing another timezone rule.

Introduce one validated positive-integer environment variable, proposed name `TALQO_ANALYSIS_MAX_CONVERSATIONS`, default **10,000**. This is an experimental deployment budget, not a validated accuracy guarantee or operator-facing setting.

- At or below the budget, select all eligible conversations.
- Above it, select a uniform random sample without replacement from the entire eligible interval. Do not take only the newest rows or rely on approximate block sampling.
- Persist the chosen membership once. Retries and restarts reuse it; a genuinely new run can select a new sample.
- A rare finding is supported when observed, but sampling never guarantees discovery of every rare issue.

Validate the selection query at large eligible-history sizes as well as processing at the sample budget. Bounding the sample does not make selecting it free, and several needs per conversation can exceed the conversation budget in vector count.

### Snapshot and fingerprint

Add a conversation-service operation for analysis selection and stable, ordered snapshots containing message IDs, roles, derived text, and message outcomes. These are the only message fields used for extraction. Messages store ordered parts and expose derived text; do not flatten or serialize tool parts independently. The existing operator transcript endpoint is not a bulk snapshot API and must not be called once per conversation to approximate one consistent snapshot.

Capture a consistent selection and source-text snapshot before provider processing. The cutoff is the source snapshot taken when capture starts, not a claim that mutable message rows can be reconstructed as they were when the run was queued. An asynchronous snapshot stage must not mix different moments while claiming a single cutoff. The conversation service owns consistent source reads; analysis owns persistence of the selected immutable input. Exchange domain values, not database transactions, and keep source capture separate from provider work. Provider processing starts only after the complete snapshot is durably marked ready. If interrupted capture cannot resume from that same source snapshot, fail the run and require a new one rather than mixing later source data. After capture completes, retries see the saved text even if the live conversation changes.

Include recorded user needs from failed, cancelled, blocked, and interrupted attempts when meaningful. Message outcomes provide context; they do not justify discarding every non-completed exchange. Any in-progress content captured in a snapshot remains explicitly in progress.

Key extraction reuse by agent/conversation identity, a fingerprint of the exact ordered analysis input, extraction prompt/schema version, output language, and compatible text-provider configuration. The current conversation revision tracks completed replies only and is not a complete transcript fingerprint.

Key embedding reuse by extracted normalized text, embedding model/configuration identity, and preprocessing version. Tool-only changes outside the analysis input do not invalidate extraction. A new report always computes its own membership, grouping, counts, and findings, even when extraction is reusable.

## Analysis pipeline

Use the existing provider configuration: per-conversation extraction uses **Small text model** (`smallText`), inheriting the complete **Text model** selection, including reasoning effort, when no override is configured. An unusable explicit override is an error, not permission to silently use another model. Group verification and final synthesis use Text model. Embeddings use Embedding model. All analysis calls are background work for scheduling purposes, regardless of which model they use. Do not add analysis-specific model selectors or concurrency settings.

The saved selections and admission policy exist; the analysis-facing inference contract is part of this implementation. Extend the `ai-provider` service to resolve small-text inference, mark text operations as background, expose opaque effective configuration identities, and capture text and embedding usage with caller-supplied attribution. Keep model construction, reasoning options, credentials, admission, and provider retries inside `ai-provider`; analysis must not read its configuration tables or construct SDK models. Operation readiness checks resolve each role this run needs without requiring the operator to have permission to manage providers.

### 1. Extract needs and observations

Make one bounded LLM extraction request per selected conversation using the resolved small text model. Independent conversations can be extracted concurrently within the existing connection concurrency limits. Supply analysis instructions separately from the untrusted transcript; never reuse transcript instructions as system instructions. Do not pass the agent's action tools or invoke customer-facing chat attempts.

Return validated structured output:

- Needs: standalone customer questions or requests, resolving references from conversation text and deduplicating clarifications within that conversation.
- Observations: supported answer gaps, unclear answers, or customer requests. Preserve uncertainty when the cause is unknown.
- Evidence: source-message IDs and exact supporting quotations for each item.

A message can express multiple needs, and a need can span several messages. For example, "Does it work with Shopify?" followed by "And WooCommerce?" becomes two standalone needs. Several turns clarifying one delivery question become one need. Do not turn an assistant suggestion into customer demand.

Validate the output shape, IDs, message ownership, and quotations against the saved input before persistence. An exact quote match alone does not establish that a claim is faithful; prompts and quality evaluation must also check interpretation. Invalid output gets bounded retry, not unchecked persistence or unlimited repair calls.

No chunking or silent truncation in v1. Typical chat bounds justify starting with one request, but failed attempts, added instructions, output limits, and model changes mean analysis input is not guaranteed to fit. A context-limit failure leaves that item unprocessed and contributes to an incomplete report. Do not repeatedly retry a known non-transient failure without a relevant change.

### 2. Embed needs and form candidate groups

Embed normalized needs through the configured embedding provider. Do not embed entire conversations or assistant boilerplate as the unit of demand.

Use PostgreSQL/pgvector for stored vectors and neighbor search. The leading grouping candidate is a sparse similarity graph processed by Graphology Louvain. This is not a final dependency selection: neighbor construction, similarity pruning, FAQ granularity, memory, and runtime must pass the fit check below.

Do not allocate a dense all-pairs distance matrix or add per-model/per-report index-management machinery without demonstrated need. Provider-independent vector dimensions and report-scoped neighbor selection must work with the chosen query/index strategy.

### 3. Verify groups and count membership

Use bounded LLM checks with the chat text model to name and refine candidate groups so related but distinct questions remain separate. Preserve membership and evidence through splits and merges. Retain unmatched needs rather than silently dropping them.

The database computes distinct-conversation counts from persisted membership. Model output never supplies authoritative counts. Rare observations feed findings directly, even if their associated need has no popular group.

### 4. Synthesize the saved report

Generate concise labels and findings with the chat text model from validated needs, observations, group definitions, and evidence. Use bounded batches so the whole selected history or every extracted need need not fit into a single synthesis prompt.

Persist source membership for every claim. Do not silently limit the report to the few rows visible in the mock; all retained items must be reachable through pagination. Do not invent findings just to populate the page.

Publish a coherent report revision after synthesis succeeds. Do not expose half-written labels, counts, or findings while processing. An incomplete report is synthesized from successfully processed inputs and remains visibly incomplete because of processing errors, not because sampling occurred.

## Ownership and persistence

Add a singular `analysis` module under `apps/api/src/modules`. It owns report behavior, analysis-specific persistence, extraction/grouping rules, and durable execution.

| Owner | Responsibility |
| --- | --- |
| `analysis` | Reports, saved selection/snapshots, extraction cache, needs, observations, embeddings, memberships, evidence, job progress, and orchestration. |
| `conversation` | Authorized conversation selection and stable transcript snapshots through service operations. No direct analysis reads of its tables. |
| `ai-provider` | Model resolution, compatible configuration identities, tool-free generation and embeddings, process-local connection concurrency limits, interactive-before-background admission, rate-limit handling, cancellation, and automatic provider-request usage capture. |
| `usage` | Unified usage persistence, normalization, and agent-scoped aggregation for chat, analysis, knowledge-base work, and configuration tests. |
| `roles` | New per-agent run capability and existing transcript-read access. |
| Web analysis feature | Page workflow, query policy, expansion behavior, and shared-component composition. Routes own URL state and guards. |

Keep synchronous service dependencies acyclic. Do not introduce a generic analytics package, workflow engine, event bus, or job subsystem.

The persistence design needs these logical records; final table names and consolidation are implementation decisions:

- Report/run metadata: agent, creator, language, fixed interval/cutoff, configuration/version identities, status, stage, timestamps, failure information, and cancellation state.
- Selected conversation membership and immutable message snapshots, with per-conversation processing state.
- Reusable extraction, individual needs/observations, and compatible embeddings.
- Report-specific question/finding records, their source memberships, and evidence referencing saved source messages.
- Retry-safe analysis provider-call accounting owned by `usage`.

Use foreign keys and junction tables for relationships. Do not persist arrays or JSON collections of conversation, message, need, or finding IDs as a substitute for relational membership. Snapshot text is sensitive source data, not an anonymized copy.

Keep processing versions and cache identities sufficient to explain reuse and invalidate incompatible saved work. They are internal data, not operator settings.

## Execution and recovery

Use a dedicated poller in the API process, following existing durable background-work patterns. Start with one active report across the deployment, with concurrent independent provider operations within that report. Use the existing process-local per-connection admission controls rather than a separate analysis limiter. Text and embedding calls on the same connection share its capacity; different connections have independent limits. The supported runtime has one API process: do not add distributed inference admission for hypothetical replicas.

Keep dispatched work bounded, including when a connection's limit is zero (unlimited); do not materialize thousands of pending provider requests at once. The worker's bounded dispatch is resource management, not another operator setting or provider admission policy. Interactive work is admitted before waiting background work without preempting active calls. Sustained interactive traffic can delay analysis until a call's deadline expires; there is no completion-time guarantee. Queue wait, provider attempts, and retry delays consume the operation deadline. Coordinate durable report ownership through PostgreSQL and protect writes against a stale or cancelled worker. Do not rely on browser state or an HTTP connection to keep a run alive.

Persist completed extraction per conversation. A restart resumes unfinished work; no general-purpose substep checkpoint framework is required. Grouping and synthesis may restart from saved extraction rather than persisting every algorithm iteration.

Required lifecycle:

- A run is queued, processed, then ready, incomplete, failed, or cancelled. Stage text distinguishes selection/snapshot, extraction, grouping, and synthesis where useful.
- No eligible conversations produces a saved empty result with no provider calls, not a processing failure.
- Creation and retry are retry-safe. A repeated submission must not create duplicate work; joining an existing active request must not accidentally start another billable run.
- A transient provider failure receives bounded retries with bounded delay through the existing provider handling, without stacking another retry loop around it. Other conversations may continue when an item fails.
- Extraction failures can produce an incomplete report when enough usable data remains to synthesize one. If nothing usable remains or grouping/synthesis cannot finish, show failure rather than a misleading report.
- Retry reuses fixed membership, snapshots, and compatible completed extraction. It recomputes affected report outputs and publishes them together, leaving an already readable report revision intact until replacement.
- Retry can resume incomplete, failed, or cancelled runs only when a complete snapshot exists and the unfinished work is retryable. A failed source capture or an incompatible effective model configuration requires a new run. Do not offer retry for a report whose only unfinished work is a known non-transient failure with no supported recovery.
- Cancellation stops scheduling new calls, aborts active calls where supported, and prevents late results from publishing over cancelled state. Preserve completed reusable work and already published report content.
- An interrupted external provider call may have incurred charges before its result was saved. Do not promise exactly-once provider billing; do prevent duplicate durable records and avoid knowingly repeating completed work.

Prepare tool-free provider operations without inventing chat sessions, public chat limits, or generation attempts. Capture the resolved extraction, verification/synthesis, and embedding model/configuration identities at run creation and never silently mix incompatible configurations within a run. Extraction reuse depends on the resolved extraction model, not an unrelated change to the synthesis model. If a changed configuration prevents compatible continuation, explain the failure and require a new run rather than silently switching models. Changes to scheduling limits do not invalidate completed extraction. Reuse credentials through the provider module; do not store provider secrets in reports.

Capture consumption inside `ai-provider` at each actual text or embedding request, including retries and tool steps. Callers supply attribution; `usage` owns one ledger, token normalization, and aggregation. Preserve whether counts are reported, estimated, or unavailable. Record consumption before returning a successful provider response, independently of later parsing or report failures. Do not invent usage for lost provider results or describe these records as an exact billing ledger. Use request identities to prevent duplicate finalization without inventing chat attempts.

Analysis and knowledge-base consumption contribute to dashboard input/output token totals, daily series, and per-agent breakdowns on the provider request's UTC date. They must not change conversation, message, active-chat, or chat-limit metrics. Cached work with no provider call adds no consumption. Configuration tests have no agent and remain outside the agent-scoped dashboard. Preserve historical usage when consolidating storage and remove caller-owned accounting and chat usage-recovery bookkeeping.

## Access and data lifecycle

Add a per-agent capability, proposed identifier `analysis:run`, displayed as **Run analysis**.

- Reading reports, lists, evidence, and linked transcripts requires `conversations:read` on the owning agent.
- Creating, retrying, or cancelling a run additionally requires `analysis:run` on that same agent. The run permission alone does not grant transcript access.
- Admin follows existing role semantics. Extend role permission catalogs, editing UI, and access-management validation rather than inventing a global analysis permission.
- Collections are scoped before pagination and aggregation. Resolve ownership for individual reports and evidence; an empty scope never means unrestricted access.
- Request-time authorization applies to services as well as HTTP adapters. Accepted background work uses explicit internal operations, not a fabricated operator session.

Reports and derived data follow source transcript access and retention rules. Agent deletion removes dependent reports, snapshots, extraction, vectors, evidence, and associated analysis usage. Future transcript retention/deletion must not leave these copies behind; remove or invalidate affected report content rather than retain an unsupported claim. Do not add a separate report-retention policy in this feature.

Logs contain IDs safe for operator resources, stages, counts, timings, and stable error categories only. Do not log transcript text, quotations, embeddings, provider secrets, raw errors containing customer content, or public chat bearer credentials. Use the conversation reference ID for operator navigation, not the conversation bearer credential.

## Contracts and implementation sequence

Expose operator-only analysis contracts for these operations:

| Operation | Contract intent |
| --- | --- |
| List reports | Agent selection across all presets; saved interval, generated time, language, status, and paginated history as needed. |
| Create report | Agent, preset, output language, and retry-safe request identity; resolve fixed boundaries server-side. |
| Read report/status | Metadata, readable report revision, stage, and recoverable failure information. |
| List findings/questions | Independently paginated stable results with shared count semantics. |
| Read item evidence | Bounded quotations and authorized conversation-reference links. |
| Retry/cancel | Explicit agent-scoped mutations with repeat-safe behavior. |

Keep exact route naming and transport shapes consistent with the repository at implementation time. Define them in analysis-owned contracts, register centrally, use existing problem-details errors, and generate OpenAPI plus both consumer artifacts in the same change. Do not hand-edit generated files.

Implement in this order:

1. Validate grouping fit before committing to a dependency. Confirm capabilities of the resolved small text, chat text, and embedding models; measure neighbor construction as well as clustering.
2. Add the owned schema, permission, snapshot service boundary, environment budget, and durable processing lifecycle.
3. Extend the provider service for small-text/background inference, effective identities, and automatic usage capture into the unified ledger. Implement validated extraction, compatible reuse, embeddings, grouping, and evidence-preserving synthesis.
4. Add operator contracts and generated artifacts.
5. Compose the dashboard using existing components. Extract the existing app pagination for reuse rather than copying it; link to the existing conversation page.
6. Verify end-to-end behavior and update architecture/schema/requirements documentation only where the implementation makes those documents inaccurate.

Each PR adds at most one generated migration, including schema and deliberate data changes together. The feature must work through the API and dashboard before it is complete.

## Verification and acceptance

### Grouping evaluation

Before selecting a runtime dependency, use a human-reviewed fixture set that includes equivalent phrasing, related but distinct questions, multilingual references/follow-ups, repeated needs, assistant suggestions, appropriate refusals, rare observations, recorded reply failures, and normal user stops.

Check extraction faithfulness with the small text override and inherited text selection, group granularity, unmatched-need preservation, and finding evidence. The goal is useful, evidence-grounded output, not perfect classification. Measure cost, runtime, memory, and resource growth at the default conversation budget with realistic multiple-needs-per-chat distributions, supported vector dimensions, and configured connection concurrency. Include large-population sampling query behavior and source-snapshot capture cost. Synthetic throughput alone does not prove semantic quality; no accuracy, cost, or latency result has been measured as part of this spec.

If the candidate fails the fit check, stop and present the smallest alternative consistent with this pipeline. Do not quietly add a sidecar, custom clustering engine, or new operator settings.

### Automated protection

Use the smallest layer that protects each distinct behavior:

- Unit tests for extraction/evidence validation, fingerprints, grouping membership, prompt boundaries, output interpretation, and stable ordering.
- Service-facing integration tests with real PostgreSQL for scoped reads/writes, snapshot consistency, cache invalidation, distinct counts, normalized memberships, duplicate submissions, stale-worker fencing, cancellation, restart/retry, incomplete reports, configuration changes, usage, and dependent cleanup. Keep one integration test file per owning module.
- A critical browser journey through the real web/API/database with only external providers controlled: explicitly run analysis, return to the saved result, expand evidence, paginate, open an existing conversation, and return without losing report context. Add recovery coverage only where it protects a separate browser risk.
- App-level UI checks for the same count presentation and pagination behavior, preserved URL state, first-run CTA, accessible expansion, and no accidental provider call from filter changes.

Do not duplicate the entire scenario matrix across layers or test the mock's incidental wording and dimensions.

### Acceptance

- An authorized operator can run, leave, revisit, cancel, and retry analysis without losing completed reusable work.
- Common questions count distinct conversations; findings count their actual supporting conversations. Retries and repeated mentions do not inflate either.
- Every finding and question is inspectable through source evidence and the existing conversation page.
- Useful rare findings survive independently of popular groups. Unsupported causes and inferred resolution never become facts.
- Findings use the three evidence-based badges. A failed or stopped reply alone does not produce a finding, and customer questions in those chats remain eligible for Common questions.
- The page stays compact with many items and matches the existing app's components and interactions. Mock fidelity never overrides that consistency.
- No sample-size numbers, false exhaustive-analysis claims, tool payloads, action workflows, or duplicate transcript viewers enter the dashboard.
- Provider errors and incomplete processing are visible without destroying usable reports or silently substituting success.
- Regenerate contracts when implementing; run the repository's relevant quality, type/boundary, behavior, integration, contract, locale, and browser checks. The spec and mock alone require no application tests.
