# WebMCP website actions

Implemented with this change. Extends [client tools](2026-11-12-client-side-tools-design.md).

## What changes

When Website actions is enabled, Talqo automatically discovers and prefers suitable same-origin WebMCP tools. For example, the agent can search for products, prepare a cart and check delivery options with a tool that first appears at checkout, all in one task. The shop registers its tools once.

Keep the existing Website actions switch and SDK opt-in. Update the switch description. The widget and custom UIs share SDK behavior. The appearance preview stays isolated from dashboard tools. No new settings, backend MCP connection or database changes.

## One client tool per action

The SDK uses [Chrome's experimental WebMCP API](https://developer.chrome.com/docs/ai/webmcp/imperative-api) when `document.modelContext.getTools` and `executeTool` are available. Discover JavaScript and form tools in the current document and same-origin frames. Exclude debugging and cross-origin tools. If discovery fails or the browser lacks support, continue without WebMCP.

Adapt each registration to an ordinary client tool with its own description, schema and local `execute`. Keep the browser handle in the closure and call `executeTool(handle, args, { signal })` with the site's validated arguments. Treat site metadata and results as untrusted. Keep the original site name for the model and transcript metadata.

Use the existing client validation and payload limits. Supply a local validator for the site's JSON Schema, including any declared output schema. Skip unsupported definitions. Preserve all existing client tool slots. Admit up to 32 WebMCP tools in stable order within the remaining manifest and model input budgets. Warn about omissions without logging page content.

## Changes during a task

Use one replaceable list of WebMCP client definitions. Include it on WebSocket `start` and `resume`. While a task is active, refresh it on `toolchange` and send the full replacement in one `webmcp-tools` frame. An empty list clears it. Finish any pending refresh before returning a website action's result. Stop listening when the task ends.

Each replacement gets fresh, unique client tool names. Discard old handles and reject calls for retired names, even if the site registered another tool with the same public name. This also separates tools from different frames. No revision field or update acknowledgements are needed.

`conversation` accepts replacements only from the active authenticated session with Website actions enabled. Validate the whole list and keep only the latest. Other tool bindings stay fixed. Use the existing website action budgets, cancellation and history.

WebMCP tasks must be able to resume after same-origin navigation in the same tab, regardless of which other tools are registered. Install the new document's list before continuing. Never replay a call.

`ai-provider` refreshes the WebMCP entries in the existing tools object at `prepareStep`, before the next model request. Starting a new generation would duplicate history and usage handling. A simulated provider confirmed `streamText` reads the updated object, executes a new tool and rejects a removed one. The AI SDK does not guarantee this behavior, so keep a regression test.

Signal support in the embed configuration so new SDKs omit the extension with old APIs. Old SDKs can omit the list.

## Verification

- Exercise a real WebMCP registration and a form in Chromium with the widget, SDK, API and database. Change tools during one task and navigate to checkout. Verify the tool receives exactly its declared arguments, runs once and appears in live and saved chat.
- Cover custom SDK opt-in, unsupported browsers, same-name registrations, invalid schemas, limits and a disabled agent receiving a stale list.
- Verify tool removal, Stop and a lost connection after submission cannot dispatch a replacement or duplicate action. Test the model loop with a simulated provider. No paid calls are required.
