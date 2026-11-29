# AI configuration overhaul

## Status

Approved for implementation.

This design replaces the role-owned provider configuration in the 2026-08-20 AI provider configuration spec. Existing supported providers, authentication methods, permissions, and endpoint trust policy remain in place.

## UI reference

The [interactive HTML mock](2026-11-29-ai-configuration-overhaul-mock.html) illustrates the layout, grouping, and interactions. Treat it as a reference, not a pixel-perfect design or production implementation. Use the app's existing components, design tokens, and responsive conventions. This spec governs behavior; the mock's simulated requests and standalone code do not.

## Goal and scope

Separate saved provider connections from deployment-wide model selections. Make `ai-provider` responsible for inference configuration and execution policy so other modules request inference without managing providers or the AI SDK.

Included:

- Multiple named connections of the same provider type.
- Independent provider add/edit dialogs, followed by one model configuration container.
- Required text and embedding selections, plus an optional small-text override.
- Reasoning effort for text selections, with automatic capability discovery where available and custom entry.
- A concurrent request limit per saved connection, defaulting to 10, with 0 meaning unlimited.
- Bounded retries for temporary inference failures, including retryable 429 responses.
- Migration of existing connections and model selections without unnecessary knowledge-base reindexing. Existing saved keys are discarded and must be entered again.

Excluded:

- Using the small text model for any current feature.
- Per-agent model overrides, automatic model routing, or provider failover.
- Requests-per-minute or tokens-per-minute configuration.
- Adaptive concurrency, a distributed queue, or a new required service.
- New provider types, arbitrary provider option editors, and unrelated module cleanup.

## Module boundary

`ai-provider` owns saved connections, model selection, credential resolution, SDK integration, reasoning configuration, request admission, retries, cancellation cleanup, and provider error translation.

Other modules own their business workflows. They supply messages, instructions, available tools, output limits, deadlines, and cancellation. They consume output, record usage, and decide how their workflows respond to failure.

Callers must not:

- Read connection settings or credentials.
- Construct SDK providers or language/embedding models.
- Choose a provider connection for ordinary inference.
- Acquire request slots, retry provider calls, or interpret vendor response bodies.
- Pass provider-specific reasoning options.

Retain the existing caller-facing operations where they satisfy this boundary:

- `canGenerateText()` checks whether the selected text configuration is locally usable.
- `prepareTextOperation(...)` returns a prepared text operation with identity and invocation behavior.
- `prepareEmbeddingOperation(...)` returns an embedding operation and an opaque embedding identity.

Prepared operations pin their effective configuration so their reported identity matches the inference they perform. They must not expose SDK models or require provider orchestration by callers. A prepared operation is not a concurrency reservation.

Keep model/provider identity and usage available for existing accounting and diagnostics. Provider identity in existing events remains the provider type, not the saved connection identifier. Keep the embedding identity opaque to the knowledge-base module.

Changes to callers are allowed when they remove inference responsibilities or adapt an inadequate service contract. Do not preserve a poor interface merely to avoid edits outside the module. Do not move conversation persistence, MCP lifecycle, ingestion, or knowledge-base search into `ai-provider`.

## Dashboard

### Providers

The top section is a vertical flex container with one saved connection per row. Each row shows its name, provider type, non-secret connection summary, concurrent request limit, and edit/remove actions. Place the "Request limit" label above the value, such as "10 at once", including on mobile. Do not show a redundant "Credentials saved" status on provider rows. Saving a static connection requires its credentials; deployment identity remains a supported authentication method without a stored key.

Use the existing app button styling and dialog behavior used by MCP configuration. Keep the labeled add button in the Providers section header on every screen size. Intentionally do not use MCP's floating mobile action, because this page also contains model configuration and a page-level floating button would obscure which section it acts on. Match MCP's inline add action in the empty state as well. Reuse presentation components, not MCP domain code. Do not copy the MCP two-column layout.

The add dialog contains:

- A connection name.
- Provider type.
- The provider's existing authentication and connection fields.
- Maximum concurrent requests, prefilled with 10. Helper text explains that 0 means no limit and that other requests wait.

Each connection saves independently. A provider can be saved before any model selection exists. Discovery success is not a prerequisite for saving.

The edit dialog never loads saved secrets into inputs. Show whether credentials are configured. Leaving replacement credentials empty preserves the stored credentials; entering replacements updates them atomically. Keep required credential groups complete according to the existing provider rules.

Provider type is fixed after creation. A different type requires a new connection. Changing the authentication context of a static connection requires replacement credentials, preserving the existing protection against sending saved credentials to an edited endpoint. Names and concurrency changes do not require credential replacement.

Saving an edited connection affects subsequent prepared operations that use it. Existing prepared operations retain their pinned configuration. If the edit changes the effective embedding model context, show the existing reindex warning before saving. A name, credential replacement, or concurrency-only change does not change the embedding identity.

### Models

Below the provider list, one container contains:

| Selection | Fields |
| --- | --- |
| Text model | Saved provider connection, model identifier, reasoning effort |
| Embedding model | Saved provider connection, model identifier |
| Small text model | "Same as text model" by default, or an explicit connection, model identifier, and reasoning effort |

The small-text setting includes a short explanation that it is used for chat analysis. Chat analysis is follow-up work and is not implemented by this change.

Provider choices include saved, active connections that support the relevant operation. Model identifiers retain the current searchable selector and manual-entry behavior. Azure continues to use a callable deployment identifier.

When a selection changes to another connection, clear its dependent model and reasoning values rather than silently applying them to the new connection. Do not change the other selections. Changing a text model resets its explicit reasoning value to provider default.

One Save button commits all model selections atomically. The initial save requires both text and embedding selections. Absence of a small-text override means inheritance, not an incomplete third selection.

An inherited small-text selection follows the complete saved text selection, including reasoning. Store no copied provider, model, or effort values for inheritance. Removing an override restores inheritance.

### Drafts and interaction

- Provider saves refresh connection choices and discovery state without resetting model drafts.
- Use stable connection identifiers so renames and list reordering preserve selections.
- Failed saves retain input and show errors in the dialog or model container that owns the action.
- Prevent duplicate submissions and do not dismiss a pending dialog.
- Closing a dialog clears transient secret input. Reopening starts from saved redacted state.
- Preserve existing keyboard interaction, accessible labels, error announcements, and focus restoration.
- Distinguish loading, no connections, empty discovery results, and discovery failures.
- Refetching the same settings must not overwrite unsaved edits. A revision conflict preserves the draft and requires an explicit reload/reconciliation.

## Discovery and reasoning

Discovery belongs to a saved connection, not a text or embedding credential role. The API resolves its credentials server-side. Model selection never requires sending the API key again.

Share model-list results between selections using the same connection. Key results by connection and its current revision, and discard stale responses after a connection or selected model changes. Keep caches free of secrets.

Reasoning discovery reports supported levels when documented provider metadata or a public SDK capability API supplies them, or when a provider names its accepted values in a rejection. It distinguishes known support, known lack of support, and unknown support. Unknown is not equivalent to unsupported. Do not import private SDK catalogs, add a required external catalog service, or infer capabilities solely from arbitrary deployment names. A rejection probe sends one minimal request, uses only the values the rejection names, ignores any generated output, and never retries.

The reasoning control:

- Defaults to "Provider default", which sends no explicit effort override.
- Offers detected levels when available.
- Allows custom text entry, including when discovery fails, returns no levels, or cannot identify the model.
- Preserves the configured value when discovery cannot confirm it.
- Does not offer reasoning configuration for embeddings.

Use the same selector interaction as the model field. Do not add a separate explanatory paragraph below the text-model row about detected levels or leaving the field empty. Represent "Provider default" within the control; show actual validation failures next to the relevant field.

Detect available choices rather than automatically selecting a non-default effort. Changing metadata must not change saved behavior.

Use the installed SDK's portable reasoning parameter for its supported portable values. Custom values require a provider-specific encoding within `ai-provider`. A provider or SDK may reject an invalid value; expose a safe error rather than silently omitting, coercing, or falling back from the configured custom value.

The installed SDK has a closed portable effort set. Verification through public provider APIs and intercepted outgoing requests confirmed that OpenAI Responses, Azure Responses, OpenAI-compatible, and Bedrock forward custom values. Anthropic, Google, and Mistral validate fixed sets and reject unknown values before sending a request. Keep custom entry available and expose those rejections through configuration testing and safe inference errors. Do not patch the SDK or rewrite outgoing requests to bypass validation.

No production inference selects the small text model yet. Configuration testing may explicitly test its override. Define and verify its inheritance within configuration resolution, but do not add a speculative public inference mode or unused routing framework.

## Configuration testing

Add "Test configuration" next to Save in the model container. Test the current model draft against its saved provider connections without saving model selections or changing revisions. Save does not depend on a successful test.

Run a minimal real text generation and embedding request, plus a small-text generation only when it has an explicit override. Use the draft reasoning settings, no tools, bounded output, and a bounded deadline. Do not add a usage-charge disclaimer below the test button.

Show a result for each tested selection. Distinguish success, a safe provider rejection, timeout, and cancellation. Preserve the draft after failures. An inherited small model does not duplicate the main text test. Changing a relevant model field or provider revision invalidates its previous result.

Testing goes through the same module-owned inference, admission, reasoning, and retry implementation as ordinary calls. It is interactive work. A permission-protected management operation accepts the model draft and connection references, never returns credentials, and cannot accept arbitrary messages, tools, or unbounded generation settings.

## Request admission

The limit belongs to a saved connection. Text, embeddings, and any future small-text inference on that connection share its capacity. Different connections have independent capacity, even when they use the same provider type. Explain this scope in the operator-facing helper text.

Accept safe nonnegative integers within the persisted integer range. Default new and migrated connections to 10. Reject negative, fractional, non-finite, and out-of-range values. Zero disables the connection's limit.

Ten is an initial product default, not a measured provider quota. A concurrency ceiling does not guarantee avoidance of requests-per-minute, token, account-wide, or provider overload limits.

Use one module-owned admission queue per connection in the API process. Admit waiting interactive work before waiting background work, with FIFO order within each class. Chat generation and chat retrieval embeddings are interactive; knowledge-base indexing is background. Discovery is interactive operator work. Callers may identify background work through a semantic operation option, but numeric priorities and scheduling policy stay inside `ai-provider`. This may require a small knowledge-base caller change.

Priority applies at admission, not by interrupting provider calls already running. Sustained interactive traffic may postpone background work until its deadline expires; strict chat-first scheduling does not promise background fairness. Do not add reserved slots or another scheduling setting.

The supported architecture has one API process. Do not add PostgreSQL leases, Redis, or cross-process coordination for hypothetical replicas. Use a small internal two-class limiter. Queue objects, queue identifiers, queue inspection, and scheduling controls are not part of another module's interface.

The queue must support thousands of waiting requests. Use constant-time enqueue, dequeue, and removal of an arbitrary cancelled waiter without repeatedly sorting or shifting the pending collection. Keep waiter records small, remove abort listeners after settlement, and release references after admission or cancellation. Do not copy prompts, tool records, or credentials into scheduling metadata.

This remains a process-local queue, not durable job storage. A process restart loses waiting inference requests. Workflows that need durable analysis jobs must persist those jobs with their business owner and submit inference only when executing them. Do not move durable job ownership into `ai-provider`.

Admission applies to each actual provider inference call, including later model calls after tool execution and SDK retries. A streaming call holds its slot until its provider stream ends, fails, or is cancelled. Release the slot before local MCP execution and before an SDK retry backoff. Do not hold a slot for an entire conversation.

Model discovery on an existing connection uses the same admission mechanism, subject to its existing bounded discovery deadline.

Waiting is cancellable and consumes the operation's deadline. Expired or cancelled waiters must not later contact the provider. Release slots and queue entries on every terminal path. Streams that callers stop consuming must cancel the underlying provider work and release capacity.

Changing a limit updates the existing connection queue rather than creating a second independent pool. Lowering the limit does not abort active work; new calls wait until capacity is available. Raising it or setting it to zero admits waiting calls. Operation preparation does not reset queue state. Keep queue state only while it is needed by configured connections or active work.

## Retries, deadlines, and failures

Enable the SDK's two retries for retryable text and embedding request failures instead of the current `maxRetries: 0`. This permits up to three attempts per provider call. Use its exponential backoff and supported `Retry-After` handling; do not build a second retry loop around it.

The installed SDK treats retryable HTTP 429s as eligible for retry. It also retries other failures marked retryable. Its retry-header handling accepts bounded delays, generally below 60 seconds, and otherwise uses exponential backoff. This is bounded recovery, not a guarantee that every 429 succeeds.

Queue wait, provider attempts, and retry delays consume the same applicable operation deadline. Do not reset the deadline for each attempt. Preserve caller cancellation and existing embedding timeout behavior.

Leave automatic mid-stream recovery disabled. Do not replay a conversation or completed MCP actions after partial output. A 429 on a later model call may retry that call without rerunning earlier tool actions.

When retries exhaust or a deadline expires, return a safe module-level failure through the existing operation contract. Persistent quota exhaustion must not loop indefinitely. Do not silently change models, ignore an explicit reasoning setting, or return an empty successful result.

Preserve current domain behavior outside inference. For example, the knowledge-base module may still degrade retrieval after an embedding failure; `ai-provider` must not turn that failure into fabricated success.

Error translation must recognize wrapped SDK retry errors so context-limit classification and other existing module-level guarantees remain intact. Provider response bodies, credentials, connection URLs, and raw error messages must not leak into public errors or request events.

## Persistence and management API

Keep all owned tables, domain behavior, contracts, and persistence in `ai-provider`.

Use normalized records:

- A provider connection record owns a stable identifier, name, provider type, authentication mode, validated non-secret settings, encrypted credentials, concurrency limit, revision, and timestamps.
- Model selection records reference connections through foreign keys. Each role has at most one selection. Text selections additionally store a nullable reasoning effort.
- A settings revision protects the atomic save of all model selections. An absent small-text row represents inheritance.

Settings and encrypted credential envelopes may remain structured JSON values. Relationships must use foreign keys, not JSON collections of connection identifiers. Keep the provider definition registry as the single source for supported operations, authentication methods, fields, and discovery metadata. Keep SDK construction in the module's provider-specific implementation.

Expose separate management operations for:

- Supported provider metadata.
- Listing, creating, updating, and removing redacted provider connections.
- Reading and atomically saving model selections.
- Discovering models and reasoning capabilities for a saved connection.
- Testing draft model selections through bounded inference without saving.

Provider edits use that connection's revision. Model saves use the settings revision. Creating or editing an unrelated connection must not cause a spurious model-settings revision conflict.

All management operations retain the existing `AiProviderManage` permission. Validate input and return the repository's normal problem responses. Regenerate OpenAPI and both generated clients in the same implementation change.

Model saves and provider removal must serialize their reference checks so a concurrent save cannot attach a deleted connection. Reject unknown or operation-incompatible references without partial writes. Use restrictive foreign keys rather than cascading selection deletion.

### Removal and recovery

Do not remove a connection referenced by a saved text, embedding, or explicit small-text selection. Explain which selection uses it and require the operator to reassign and save first. Never cascade-delete selections or silently choose another connection.

Removing an unused connection requires plain-language confirmation and hard-deletes the record and its encrypted credentials, consistent with existing MCP connection deletion. Do not add soft deletion, a restore endpoint, or a trash-management page. Explain that recovery requires adding the connection again with credentials from the provider; never claim that a deleted secret can be recovered from Talqo.

If another operator removes a connection selected only in a local draft, preserve that draft and show that the connection is unavailable. Saving must fail safely until the operator chooses an active connection.

## Migration and compatibility

Generate at most one migration containing schema and data changes. Generate Drizzle metadata through Drizzle and inspect the SQL. Do not hand-edit migration metadata.

Convert the legacy text configuration into a named connection and text selection. When embeddings explicitly reuse text credentials, point both selections to that connection. Preserve separate embedding configurations as separate connections, even if their visible settings match. Do not decrypt and compare secrets to deduplicate connections.

Set migrated connection limits to 10, reasoning to provider default, and small text to inheritance. Preserve the settings revision and optimistic-concurrency semantics.

Existing envelopes authenticate the old configuration identifier, provider type, and text/embedding role as well as the application secret. Discard these saved credentials during migration rather than preserving old bindings or changing the migration runner. Operators must enter static credentials again. Deployment identity remains usable. The application accepts only the new connection format and contains no legacy bindings, old payload support, or compatibility paths.

Compute embedding identity from the same effective provider type, model identifier, and settings as today. Connection identifiers, names, revisions, credentials, concurrency, reasoning, and small-text settings must not enter that identity. Preserve its existing representation for unchanged effective configuration.

Reindexing remains necessary when the effective embedding model context changes. Preparation and completion comparisons continue to protect work that spans a configuration change.

A broken unused connection or unused small-text override must not disable ordinary text inference. Local readiness checks resolve only the connection needed by the requested operation.

Keep existing seed environment variables and their meaning. Adapt the module's seed and affected test setup to create a connection and model selections through the new configuration model.

No compatibility endpoint is required for the old operator configuration payload unless implementation discovers a supported consumer beyond the dashboard and repository tests. Public chat requests and SDK behavior remain unchanged apart from the intended waiting and retry policy.

## Simplifications to make

Remove the old credential-source enum, credential reuse/context comparisons between roles, stored-credential-role discovery, duplicated role-owned settings, and frontend synchronization between text and embedding connection fields.

Replace them with connection references, one credential-resolution path, connection-based discovery, and operation-specific model construction.

Do not introduce a new module, shared inference package, event bus, generic plugin system, or provider failover abstraction. Extract internal files only for meaningful responsibilities, such as admission policy or provider capability translation.

## Verification

Reuse and update existing coverage. Assign each risk to the smallest test layer that exercises the real behavior.

- Service and adapter tests verify default/explicit/custom reasoning reaches the outgoing request, unknown capabilities permit entry, small-text inheritance, relevant-connection readiness, and stable operation identity.
- Admission tests use controlled concurrent requests and streams to prove shared limits, independent connections, interactive-before-background admission, FIFO order within each class, cancellation before admission, release on failure/abandonment, limit edits, and no slot held during tool execution or retry delay. Include chat retrieval embeddings so priority is not incorrectly determined from text versus embedding operation type. Exercise thousands of queued and cancelled waiters to catch ordering, cleanup, and listener leaks without timing-based performance assertions.
- Provider-boundary tests exercise the real SDK against a controlled provider: a 429 followed by success, exhausted retries, supported retry headers, deadline/cancellation during backoff, wrapped context-limit errors, and no replay of completed tools or partial output.
- The module integration suite verifies permissions, redaction, encrypted persistence, independent revisions, atomic model saves, reference/removal races, hard deletion of unused connections and credentials, and migration from shared and separate legacy credentials.
- Migration coverage must prove existing selections and connection settings survive, obsolete credentials are discarded, and unchanged embedding identity does not trigger reindexing. A real embedding-context change must still do so.
- Focused frontend interaction coverage protects model drafts across provider saves/refetches, failed saves, stale discovery results, and secret replacement without secret reads.
- Configuration-test coverage verifies permission enforcement, no settings writes, actual draft reasoning, bounded requests, no duplicate inherited small-model request, per-selection results, and stale-result invalidation.
- Update the existing AI-configuration E2E journey for dialog-based connection management, separate saves, reload, reasoning/manual entry, and small-text reset to inheritance. Use the real app and database with only external providers controlled.
- Existing chat and knowledge-base coverage verifies that ordinary callers still request inference without adopting provider configuration or execution policy.

For implementation, run the affected quality, type/dead-code/duplication, unit, integration, contract, locale, and E2E checks required by the repository. Run mutation checks only at the final handoff boundary, not in the development loop.

## Implementation plan

1. Verify reasoning capability discovery and custom-value forwarding against the installed SDK's public provider APIs. Confirm the inference interfaces expose no caller-managed provider policy.
2. Implement owned schemas and the single SQL migration. Discard obsolete credential envelopes, preserve embedding identity and seed behavior, and leave the migration runner unchanged.
3. Implement independent connection management and atomic model selection, including conflicts, reference checks, confirmed hard deletion, and redaction.
4. Implement connection resolution, reasoning translation, the internal chat-first limiter, and bounded SDK retries. Preserve deadlines, cancellation, identity, and error classification.
5. Implement bounded draft configuration testing. Regenerate contracts and clients. Replace the AI-configuration workflow with MCP-style provider dialogs and the single model container.
6. Update focused tests and affected callers where the boundary requires it. Remove obsolete credential-source and frontend synchronization code.
7. Run the relevant checks. Update architecture, ERD, and SRS only where the implemented ownership, structure, or requirements make their current content wrong. Review whether the connection and execution-policy decisions warrant an ADR under the repository's existing rules.

If implementation reveals a required cross-module protocol change, unsupported custom-effort encoding, or migration constraint that changes this behavior, return that decision for review before proceeding.
