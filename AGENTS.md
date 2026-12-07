<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->
- Chat history sent to the model is rebuilt server-side from stored messages (client sends only the new message) — client copies can contain duplicates and grow unbounded; older turns are compressed into threads.context_summary.
- GitHub sign-in tokens live per Delta user in github_accounts (sealed, service-role only); github_connections.account_id links a repo to that account so one sign-in is reusable across workspaces.
- Past turns reach the model through flattenForModel (earlier tool calls become text records, blank replies are skipped) — replaying them as structured calls made the model return empty replies on long threads; the chat route also recovers a blank reply once and never saves one.
- Azure identity/ID semantics, built-in role GUIDs and ARM error parsing live in src/lib/cloud/azure-model.ts; ARM calls with retry/LRO/paging use azure-http.server.ts — one source of truth avoids mixing client IDs with object IDs.
- Synapse linked service/pipeline/trigger JSON comes only from src/lib/cloud/synapse-defs.ts, used by direct REST deploys and generated Terraform/YAML — keeps every deploy path producing the same Synapse Studio objects.
- Public dataset imports use private resumable part manifests and the shared source reader; original bytes and source provenance survive large downloads without whole-file acquisition buffers. Cloud byte-based loaders retain their existing memory constraints.
- Agent failures are recorded via logAgentError (src/lib/agent-errors.server.ts) into admin-only agent_errors; admin server functions re-check the admin role server-side — the page guard alone protects nothing.
- UI guidance stays in the presentation-only ui-guidance registry and HelpText controls; labels and result headers share explanations without changing stored keys or validation rules.

- Cloud name guards live in cloud/naming.ts and deploy/resource-names.ts and run before cloud writes and package generation, so UI, agent, and exported deployment paths apply the same checks without rewriting identifiers.
