# Claude MCP connector

The tracking dashboard exposes the sales workflow as a remote MCP server. Claude connects as a **custom connector** with a static Bearer token. Writes go through the same `updateLeadLifecycle` / `updateDeal` / `apply_lead_change` path as the UI (`source = mcp`).

## Connect from Claude

1. Sign in at [https://tracking.runmoreads.in](https://tracking.runmoreads.in).
2. Open **Settings → API tokens**.
3. Create a token (name, **read + write** if Claude should log calls / book / update deals, optional expiry).
4. Copy the token once. It looks like `rma_…` and is not shown again.
5. In Claude: **Custom connector**
   - URL: `https://tracking.runmoreads.in/api/mcp`
   - Auth type: **Bearer token**
   - Token: paste the value from step 4
6. Confirm the tool list loads (search_leads, log_call_attempt, post_call_update, …).

If you belong to more than one org, pass `org_slug` (for example `rma`) on tools. Platform admins looking at an org they are not a member of are **read-only**, same as org-preview.

## Local Inspector

With the app running (`npm run dev`) and a token from Settings:

```
npx @modelcontextprotocol/inspector@latest \
  --cli http://localhost:3000/api/mcp \
  --transport http \
  --header "Authorization: Bearer rma_…" \
  --method tools/list
```

Or open the Inspector UI:

```
npx @modelcontextprotocol/inspector@latest
```

Transport: Streamable HTTP. URL: `http://localhost:3000/api/mcp`. Header: `Authorization: Bearer rma_…`.

Verified locally with Inspector 2.20.0: `tools/list` returns **30 tools**. Screenshot: [mcp-inspector.png](mcp-inspector.png).

## Safety

- Read-scope tokens cannot call write tools.
- 60 requests per minute per token.
- Identical writes by the same user within 60 seconds return the previous result.
- Guardrail errors are the same copy as the UI (for example `Log a call attempt before booking a call.`).
- There is no bulk write. Every write tool takes one `lead_id`.
- Activity rows from Claude show a **via Claude** badge on the lead/deal timeline.

`get_call_transcript` is not implemented. There is no Fathom API key in this app; use Claude’s Fathom connector if you need the transcript, then pass the URL to `attach_call_recording` / `post_call_update`. Public `/share/` links and team `/calls/` links (Fathom login required) are both accepted. Transcript RPC still only understands share links.
