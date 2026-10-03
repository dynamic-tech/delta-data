# Fix echo loops, duplicate prompts, false Azure "401" findings, and long-conversation stalls

## What the screenshots show

1. **The same prompt was sent twice.** The question shows up twice in a row, and then Delta repeated it back word for word until the loop guard cut it off.
2. **Delta made claims it can't back up.** It said things like "I have refreshed my internal session state" and "Executing now…", and it blamed Conditional Access or "assignment lag" without any evidence. It also kept asking for more roles even though the service principal already has User Access Administrator.
3. **The Azure readiness page shows "No permission / Azure said 401" for everything.** I traced this to a bug in Delta. When the readiness check asks Azure about the resource group, role assignments and providers, it leaves out the standard "Bearer" sign-in prefix. Azure rejects every one of those requests as unsigned (401). That means the "No permission" results are false. A 401 means "not signed in", not "missing role", so Delta's advice about missing roles was based on a broken check.

## Plan

### 1. Fix the Azure readiness check
- Add the missing "Bearer" prefix to the readiness requests. Then audit every request Delta sends to Azure for the same mistake.
- Treat 401 and 403 differently. **401** shows as "Sign-in rejected" (check the client secret or tenant). **403** shows as "No permission", along with the role that's missing.
- Show the error code and message Azure returns, not just "Azure said 401".
- Check the role assignments at subscription level too. Then User Access Administrator or Owner at the subscription counts for the resource group, and Delta stops asking for roles you already have.

### 2. Stop duplicate prompts
- **In the chat window:** ignore a second send while a reply is in progress. Also drop an identical message sent again within a few seconds.
- **On the server:** if the newest saved message is the same text from the same user and arrived in the last 30 seconds, don't save it again. Also remove back-to-back identical user messages before anything goes to the model.

### 3. Stop Delta echoing the prompt
- Catch it early: if the reply starts by copying the user's message, stop it right away. Today the guard waits for about 4 repeats.
- Add a system instruction: never restate the user's message, and answer the question directly.
- If a reply is stopped, don't save the looping text. Save only the short notice, so the loop can't feed into later turns.

### 4. Keep Delta honest during deployments
- Add to Delta's rules: never say an action is underway ("executing now", "refreshed session") unless a tool is actually running in that same reply.
- Only name a cause when a tool result or Azure's own error message supports it. Otherwise say it's unconfirmed and suggest running the readiness check.
- If the same deployment error comes back twice, stop retrying. Delta runs the readiness check and shows its results instead of looping through "grant another role".

### 5. Compress chat history and keep long chats responsive
- **The server builds the history itself.** Today it trusts the full history sent by the browser, which can contain duplicates and grows without limit. Instead, the browser sends only the new message. The server loads the stored history, removes duplicates, and compresses it.
- **Saved summaries.** Older parts of the conversation are summarized once by AI, saved with the conversation, and reused on later turns. Only new parts get summarized again. If summarizing fails, Delta falls back to the current section-by-section recap.
- **Size limits that hold.** Large tool results are cut down sooner, and only the last few tool outputs are sent in full. Before calling the model, Delta checks the total size and shrinks the history further if needed. A long conversation always fits, and the request can't time out because of it.
- **Visible progress.** Delta sends a short "Reading earlier conversation…" status before any slow step, so the window never looks frozen.
- **No stuck "thinking" state.** If no reply arrives for a long time, the chat window shows "Delta didn't respond — retry" and unlocks the message box. Retry resends the same message once and won't create a duplicate.

### 6. Verify
- Tests for: duplicate-send removal, early detection of a copied prompt, compressed history staying under the size limit with a 500-message conversation, and the 401 vs 403 labels.
- Live checks: run the Azure readiness check on 09132026_ProdAnalytics and confirm real results, not 401s. Send the screenshot's question once and confirm it isn't duplicated or echoed. Open a long thread and confirm it still responds.

## Technical details
- `src/lib/cloud/readiness.server.ts` `mgmtGet`: `authorization: \`Bearer ${token}\``; `statusFor` splits 401/403; role check also lists at `/subscriptions/{id}` with `atScope()`, accepting Owner / User Access Administrator / Contributor role definition IDs.
- `src/components/ChatWindow.tsx`: in-flight ref + text/time dedupe; `prepareSendMessagesRequest` sends only `{ threadId, message }`; watchdog for the stuck state with a `regenerate()` retry.
- `src/routes/api/chat.ts`: rebuild history from `messages` ordered by `seq`; `dedupeConsecutive()`; skip insert on recent identical user text; on loop stop, persist only the notice.
- `src/lib/chat-guards.ts`: `detectPromptEcho(reply, lastUserText)` wired into `createLoopGuardTransform`.
- `src/lib/chat-context.ts`: `MAX_TOOL_PAYLOAD_CHARS` → 1,500 for older turns, tool outputs in full only for the last 3; final size assertion with a re-compaction pass.
- Migration: `threads.context_summary text`, `threads.summary_through_seq bigint`; incremental summary with the existing gateway model, falling back to `summariseOlder`.
- `src/lib/system-prompt.ts`: no-echo, no-unbacked-action, and evidence-only-diagnosis rules; stop after 2 identical deployment failures and run `checkAzureReadiness`.
