# MCP OAuth

Status: implemented.

## Scope

An operator connects an agent to an OAuth-protected HTTP MCP server. The authorization belongs to that connection and serves all chat clients; website visitors do not authorize individually.

Use `@ai-sdk/mcp` OAuth support rather than another library or provider-specific adapters. Talqo owns persistence, access control, and browser navigation within the MCP module.

Register the client dynamically with the authorization server. Operators only paste the MCP server address.

Client ID Metadata Documents, device authorization, client credentials grants, custom authentication hooks, pre-registered clients, and legacy SSE are out of scope. Preserve existing HTTP and stdio behavior.

## Operator workflow

```text
Existing connection dialog
  Authentication: Connect an account
  Add or save
External service: approve or deny
  On approval: save, return to Tools, and discover tools
```

Sign in before saving an OAuth connection. Until approval, setup is temporary and absent from saved connections and chat tools. A failed start keeps the dialog's input for retry. A denied or failed callback discards new setup; an edited connection retains its previous configuration and credentials until approval.

Show one status per connection. Authorized connections use the existing Connected or Unreachable status. Expired authorization uses Needs reconnecting with a Reconnect action. There is no separate account status.

Disabling retains authorization. Delete is the only removal action and removes configuration, credentials, and pending attempts. Deletion does not promise external grant revocation.

Deleting the connection or agent removes credentials and attempts. Changing endpoint or authentication mode invalidates authorization; renaming or selecting tools does not.

## Integration and persistence

Discovery and chat share the stored OAuth provider through `mcp.openTools`. Refresh existing authorization when possible. Chat never starts interactive authorization or client registration. If consent is required, omit the connection's tools and show reconnect status to the operator. Transient failures retain credentials and do not fail the whole reply.

Use the credential vault with separate purposes bound to the connection ID. Persist tokens and client information. OAuth credentials cannot coexist with header authentication or stdio configuration. Never return secrets.

Store the pending attempt as one encrypted `oauth_pending` value on the connection row. It holds the random state, PKCE verifier, initiating operator, browser session hash, redirect URI, client registration, expiry, and any proposed edit. Expire it after ten minutes. Revision zero reserves temporary new setup; only a successful callback publishes revision one. Abandoned setup is replaced when its name is retried and expired setup is removed when adding another connection for the agent.

Background OAuth writes do not increment the operator-edit revision. Saving an authorized edit requires its original revision. Require a matching authorization configuration generation so late callbacks or refreshes cannot restore deleted or replaced credentials.

Credential writes check the configuration generation captured at provider creation. Token invalidation compares the stored token with the one that failed, so a racing refresh's newer tokens survive.

Add these routes beneath `/api/agents/{agentId}/mcp-servers/{serverId}`:

| Operation | Behavior |
| --- | --- |
| `POST /oauth/authorize` | Create an attempt; return the authorization URL |
| `GET /oauth/callback` | Consume the attempt, exchange the code, discover tools; redirect to Tools |

Create and update return an authorization URL when sign-in must finish saving; otherwise they return the saved connection. Expose only a non-secret `needsAuthorization` flag for reconnecting saved connections. Regenerate both clients. No public chat contract change.

## Security

- Require agent-management permission. Callbacks also require the initiating browser session and operator. Recheck ownership and configuration generation before storing credentials.
- Reject expired, mismatched, replayed, or stale callbacks before exchanging codes. Invalid state must not consume a valid attempt. Concurrent callbacks exchange a code at most once.
- Use SDK resource and issuer validation. Pin the authorization service before redirecting; changed issuer or token endpoint requires fresh authorization. Validate callback `iss`, including required-but-missing cases.
- Construct callback and return paths in Talqo. Authorization start uses the browser `Origin` header when it is a valid http or https origin, otherwise the request origin. Persist the callback URL from that origin. Require HTTPS in production.
- Redirect callbacks to the agent's Tools tab. Failed attempts show a generic failure notice; never put provider errors or credentials in the return URL. Callback responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- Destination reachability is the operator's and the deployment's decision, as with AI provider endpoints. The app does not filter destination addresses.
- Logs contain IDs, operations, and bounded failure categories, never authorization URLs, query strings, credentials, codes, verifiers, or raw upstream errors.

No mandatory external OAuth service, proxy, or SaaS.

## Verification and acceptance

Use a local OAuth/MCP fixture with the real client. No live credentials or paid calls are needed.

- Browser journey: authorize, save, return to Tools, discover tools, deny/retry without saving, and delete.
- Service integration: separate authorization-server origin, resource binding, secret masking, authenticated tool execution, expiry, and refresh after provider reload.
- Concurrency and access: rotated-token preservation, stale-write rejection after deletion or edit, unauthorized management, and callback validation above.
- Existing HTTP and stdio behavior remains covered.

Follow repository checks for the changed code. Correct the old MCP design's shipping status only after implementation; update architecture documentation only if shared transport ownership changes.
