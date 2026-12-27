# MCP OAuth

Status: implemented.

## Scope

An operator connects an agent to an OAuth-protected HTTP MCP server. The authorization belongs to that connection and serves all chat clients; website visitors do not authorize individually.

Use `@ai-sdk/mcp` OAuth support rather than another library or provider-specific adapters. Talqo owns persistence, access control, and browser navigation within the MCP module.

Default to dynamic client registration. Offer optional pre-registered client ID, secret, and issuer. The issuer must come from the application's registration, not discovered metadata.

Client ID Metadata Documents, device authorization, client credentials grants, custom authentication hooks, and legacy SSE are out of scope. Preserve existing HTTP and stdio behavior.

## Operator workflow

```text
Existing connection dialog
  Authentication: Connect an account
  Application credentials, optional
  Save and connect
External service: approve or deny
Agent's Tools tab: connection status and discovered tools
```

Save before leaving Talqo. Authorization failure preserves configuration and offers retry without creating another connection. Before redirecting, show the authorization service's domain and explain that the account's access will be available to this agent's website visitors.

Show "Account not connected", "Connected", or "Reconnect account" separately from tool-discovery health. Successful authorization discovers tools and preserves selections by name. A denial, timeout, or invalid callback leaves the connect action available for another try, never raw provider errors.

Disabling retains authorization. Disconnecting forgets authorization and pending attempts but preserves configuration. Confirm the loss of agent access and offer reconnection. Local disconnection does not promise external grant revocation.

Deleting the connection or agent removes credentials and attempts. Changing endpoint, authentication mode, or application credentials invalidates authorization; renaming or selecting tools does not.

## Integration and persistence

Discovery and chat share the stored OAuth provider through `mcp.openTools`. Refresh existing authorization when possible. Chat never starts interactive authorization or client registration. If consent is required, omit the connection's tools and show reconnect status to the operator. Transient failures retain credentials and do not fail the whole reply.

Use the credential vault with separate purposes bound to the connection ID. Persist tokens, authorization-server binding, client information, and registration provenance. OAuth credentials cannot coexist with header authentication or stdio configuration. Never return secrets.

Store the pending attempt as one encrypted `oauth_pending` value on the connection row. It holds the random state, PKCE verifier, initiating operator, browser session hash, redirect URI, origin, and expiry, and is bound to the configuration generation. Expire it after ten minutes.

OAuth writes do not increment the operator-edit revision. Require a matching authorization configuration generation so late callbacks or refreshes cannot restore disconnected or replaced credentials.

Credential writes check the configuration generation captured at provider creation, so a late callback or refresh cannot overwrite a disconnect or an edit. Token invalidation compares the stored token with the one that failed, so a racing refresh's newer tokens survive.

Add these routes beneath `/api/agents/{agentId}/mcp-servers/{serverId}`:

| Operation | Behavior |
| --- | --- |
| `POST /oauth/authorize` | Create an attempt; return the authorization URL |
| `GET /oauth/callback` | Consume the attempt, exchange the code, discover tools; redirect to Tools |
| `POST /oauth/disconnect` | Forget authorization and pending attempts |

Extend MCP contracts with optional application credentials and non-secret authorization status. Regenerate both clients. Refresh list and detail queries after authorization or disconnection. No public chat contract change.

## Security

- Require agent-management permission. Callbacks also require the initiating browser session and operator. Recheck ownership and configuration generation before storing credentials.
- Reject expired, mismatched, replayed, or stale callbacks before exchanging codes. Invalid state must not consume a valid attempt. Concurrent callbacks exchange a code at most once.
- Use SDK resource and issuer validation. Pin the authorization service before redirecting; changed issuer or token endpoint requires fresh authorization. Validate callback `iss`, including required-but-missing cases.
- Construct callback and return paths in Talqo. Authorization start uses the browser `Origin` header when it is a valid http or https origin, otherwise the request origin. Persist the callback URL from that origin. Require HTTPS in production.
- Redirect callbacks to the agent's Tools tab with no outcome parameters. Callback responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- Destination reachability is the operator's and the deployment's decision, as with AI provider endpoints. The app does not filter destination addresses.
- Logs contain IDs, operations, and bounded failure categories, never authorization URLs, query strings, credentials, codes, verifiers, or raw upstream errors.

No mandatory external OAuth service, proxy, or SaaS.

## Verification and acceptance

Use a local OAuth/MCP fixture with the real client. No live credentials or paid calls are needed.

- Browser journey: save, authorize, return to Tools, discover tools, deny/retry, disconnect/reconnect.
- Service integration: dynamic and pre-registered clients, separate authorization-server origin, resource binding, secret masking, authenticated tool execution, expiry, and refresh after provider reload.
- Concurrency and access: rotated-token preservation, stale-write rejection after disconnect or edit, unauthorized management, and callback validation above.
- Existing HTTP and stdio behavior remains covered.

Follow repository checks for the changed code. Correct the old MCP design's shipping status only after implementation; update architecture documentation only if shared transport ownership changes.
