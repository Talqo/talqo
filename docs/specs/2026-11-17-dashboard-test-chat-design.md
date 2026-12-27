# Dashboard Test Chat Design

## Purpose

Implement FR-2.13: an operator tests an agent through a live chat on the agent page, without an embed. The chat runs the same pipeline visitors get: saved system prompt, blacklist, knowledge base retrieval, MCP tools, streaming, cancellation, recovery, and usage accounting.

## Decisions

| Topic | Decision |
| --- | --- |
| Access | `agents:manage` on the agent. Each test conversation is private to the operator who started it. |
| Visibility | Stored through the normal conversation pipeline, but excluded from the Conversations list and from conversation and message statistics. Token usage counts toward the agent's usage because it is real provider spend. |
| Limits | Exempt from the per-network daily question allowance. Keeps one active response per conversation, the input-length bound, and output caps. Concurrent generations per operator and agent are capped by the existing `TALQO_CHAT_MAX_CONCURRENT_GENERATIONS_PER_IP` value. |
| UI | A "Test chat" button on the agent page mounts the widget's own chat bundle (`widget-chat.js`), so operators test the exact chat visitors get. Only the transport differs. It needs no embed and uses the default appearance. |
| Persistence | For the life of the agent page: switching tabs keeps the chat and any reply in progress. The client uses SDK memory storage, so a reload or leaving the agent starts a new test chat; the abandoned one remains hidden and keeps its usage. |

## Data Model

One migration on `conversation`:

- `operator_id` nullable FK to `user.id`, `ON DELETE SET NULL`, so deleting an operator keeps the usage their tests produced. `SET NULL` leaves the conversation unreachable, which is the intended end state.
- `embed_access_version` becomes nullable; null marks a test chat. `embed_id` cannot, since embed deletion nulls it, and `operator_id` cannot, since operator deletion nulls it.
- Check: a test chat has no `embed_id`; an embed chat has no `operator_id`.

`generation_attempt.network_hash` becomes nullable; dashboard attempts store null so they never count against visitor network concurrency.

The FK into `identity`'s `user` table uses the schema-only foreign-key exception in `docs/architecture.md`.

## API

New operator routes under the conversation module, declared with `access.agent(agents:manage)`:

| Route | Behavior |
| --- | --- |
| `GET /agents/{agentId}/test-chat/socket` | WebSocket upgrade speaking the public chat frames. The start frame's `credential` is the conversation ID. Creates the conversation on first message. |
| `GET /agents/{agentId}/test-chat/conversations/{conversationId}` | Same session-state schema as the public session route. |
| `POST /agents/{agentId}/test-chat/conversations/{conversationId}/cancel` | Same body and semantics as the public cancel. |

The conversation ID is client-generated UUIDv4, as in public chat, but authorization comes from the operator session: the conversation must be a test chat, the caller as `operator_id`, and the path's agent. A mismatch answers `conversation-not-found`, never revealing another operator's conversation. Conversation IDs are not added to `ROUTE_ID_FIELDS`.

The socket route and the public one share one handler. Only the visitor socket supports client tools and page sessions, because they act on the host page, so the operator socket rejects a start frame that declares tools. The upgrade must come from the request's own origin. CORS does not cover WebSocket handshakes, and same-site pages still send the `Lax` session cookie.

### Service

`conversation.service` gains a dashboard send, session load, and cancel. Both sends run one turn function and differ only in how they identify the caller:

- Embed send: resolve embed, require enabled, lock embed row, per-network concurrency and daily allowance.
- Dashboard send: verify agent ownership of an existing conversation, per-operator concurrency, no daily allowance, no embed lock.

Everything after acceptance (`run`, finalization, usage, recovery, blacklist, retrieval, tools) is shared unchanged.

Repository queries backing `listConversations`, `findConversationByReference`, and the daily/active conversation and message counts filter `embed_access_version IS NOT NULL`. Usage totals are not filtered.

## SDK

`@talqo/sdk` is unpublished (`0.0.0`), so small option changes are acceptable:

- `createChatClient` accepts either `embedToken` (default WebSocket transport and optional storage, as today) or a required custom `transport` without an embed token, in which case storage is memory-only. `TransportContext.embedToken` becomes optional; the public routes fail fast when it is missing.
- `createChatTransport({ endpoints })` is the SDK's WebSocket transport over other socket, session, and cancel paths, with no client tools. Custom paths name the session themselves, so no bearer credential is sent. Frame handling, event validation, and problem-details parsing stay in the SDK, so the dashboard does not reimplement them.

## Web

- `features/test-chat/test-chat-transport.ts`: `createChatTransport` with `endpoints` built from the generated route URLs. The same-origin session cookie authorizes.
- `features/test-chat/test-chat-button.tsx`: loads `widget-chat.js` from the same place as the embed snippet's `widget.js` (`VITE_WIDGET_CDN_URL`, else the dashboard origin), then calls its `mount` in connected mode with a memory-only SDK client over that transport. The widget's Vite dev server has no built bundle, so in development the button imports the chat entry `src/chat.tsx` from it instead. The widget owns every chat state, control, and error message, so there is no dashboard-side chat UI. The mount lives until the agent page unmounts.
- The dashboard's Vite proxy forwards WebSocket upgrades on `/api`.
- Only `ai_provider:manage` can read provider health, so there is no pre-check: a missing or failing provider surfaces on send through the widget's provider error.

## Failure Behavior

- Provider missing or unusable: pre-stream `provider-error`, rendered with a pointer to the AI provider settings; the draft is kept.
- Lost `agents:manage` mid-session: the next request answers 403, shown as the widget's generic error.
- Agent deletion: conversations cascade as today; in-flight generations abort through the existing poller.
- Operator deletion: conversation becomes unreachable, usage retained.

## Verification

- Integration (`conversation.integration.test.ts`): dashboard send streams and persists; daily allowance not consumed; per-operator concurrency; another operator and another agent get not-found; dashboard conversations absent from list, transcript lookup, and conversation/message counts; usage recorded; operator deletion keeps usage.
- Access: routes without `agents:manage` answer 403, and a socket upgrade from another origin answers 400. A real socket streams a turn and rejects client tools.
- SDK unit tests: transport-only client without an embed token, memory storage enforced.
- Web component tests: the button mounts the widget chat bundle in connected mode, disposes it with the page, mounts nothing if the page unmounts while the bundle loads, recovers from a failed bundle load, and is offered to managers only. The transport addresses the test-chat routes and sends no bearer token.
- E2E: operator opens the test chat on an agent with no embeds, sends a message, closes the chat and switches tabs, and still receives the fake-provider reply.
- Contracts regenerated for web and SDK clients; SRS FR-2.13 marked Done; ERD updated for the new columns.
