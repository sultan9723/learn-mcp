# Step 03 notes: Resources and Prompts, the Other Two MCP Primitives

Live server: https://learn-mcp-step-03.sultan-malik9723.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home ~2 · total ~2
Defence video: n/a (not required until step 4)

## What I built and how to run it

Same four notes tools as step 2 (`list_notes`, `get_note`, `create_note`, `delete_note`), on a new Worker
(`learn-mcp-step-03`) with its own KV namespace, now also exposing notes two more ways:

- A resource template, `note://{id}`: `resources/list` lists every note (the SDK paginates that response),
  `resources/read` returns one note's text. Same `<note_text>` wrapper and "not instructions" label as
  `get_note` — a note is still untrusted user data, whichever primitive reads it.
- A prompt, `summarize_notes`, with one optional `tag` argument (mapped onto the existing `category` enum —
  see **My decisions**). It returns a message telling the model to call `list_notes`/`get_note` itself; the
  prompt does no summarizing on the server.
- `create_note` and `delete_note` now also call `mcpHandler.notify.resourcesChanged()`, so a client with an
  open `subscriptions/listen` stream is told the resource list changed.

### Set up KV and deploy (once)
    cd step-03-resources-and-prompts
    npm install
    npx wrangler kv namespace create learn-mcp-step-03-notes
    # put the printed id into wrangler.jsonc: "kv_namespaces": [{ "binding": "NOTES", "id": "<id>" }]
    npm run deploy

### Test it
    npm run typecheck    # wrangler types && tsc
    npm test             # tool tests from step 2, plus resource and prompt tests

### Watch a list-changed notification arrive
    # terminal 1 (keep open):
    curl -N -X POST http://localhost:8787/mcp \
      -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
      -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{}}'
    # terminal 2, while terminal 1 is still open:
    curl -X POST http://localhost:8787/mcp \
      -H "content-type: application/json" -H "accept: application/json, text/event-stream" \
      -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"t","body":"b"}}}'
    # terminal 1 prints a notifications/resources/list_changed message right after.

## My decisions

- **Dropped `bad-design.ts`.** It was step 2's own "here's a bad tool" teaching artifact, never registered,
  and has nothing to do with resources or prompts. Carrying it forward was just clutter.
- **Known deviation from AGENTS.md: still on Wrangler, not the `cf` CLI.** AGENTS.md says steps 2–20 should
  copy forward on Cloudflare's `cf` CLI + Vite, with a `cf migrate` step if the previous step was still on
  Wrangler. Step 2 was never migrated, so this step stays on Wrangler too, matching it exactly. I deliberately
  did **not** attempt the `cf`/Vite migration here: it's a real bundler-and-binding change unrelated to
  resources and prompts, and I had no `cf` binary or npm registry access available to do it safely. Flagging
  this explicitly rather than quietly working around it — if your grading rubric expects `cf`, this step (and
  step 2) still needs that migration as its own piece of work.
- **`tag` maps to the existing `category` enum**, rather than adding a new free-text field. The step only
  asked for "an optional tag argument"; reusing `category` (call, meeting, follow_up, general) keeps one
  taxonomy instead of two overlapping ones. A prompt argument is always a string on the wire regardless, so
  this didn't require any protocol-level workaround.
- **`resources/list`'s callback returns every note (up to 1,000 from one KV `list()` call), not just a page.**
  The per-template `list` callback the SDK gives you takes no cursor — the SDK itself paginates the combined
  `resources/list` response afterwards. For more notes than that, the `note://{id}` template still reaches any
  note directly, which is the point of a template vs. a flat list (see practice question 15).
- **List-changed goes through `mcpHandler.notify`, not `server.sendResourceListChanged()`.** `buildServer()`
  runs fresh per request (stateless Worker), so a per-request server's own notification method would be
  shouting into a room that's already been torn down. `mcpHandler` is the one thing that survives across
  requests (within one Worker isolate) and owns the `subscriptions/listen` event bus, so that's what the
  create/delete handlers call.

## Tool, resource or prompt?

- `list_notes`, `get_note`, `create_note`, `delete_note` — **tools**. The model decides when it needs them,
  with parameters it chooses (a search term, a note's id, free text to save). None of that fits something a
  host just attaches.
- `note://{id}` — **resource**. Fixed data at an address; the host/user decides whether to attach a specific
  note to the conversation, the model doesn't fetch it on its own initiative.
- `summarize_notes` — **prompt**, but the weakest-justified primitive of the three. It's really a canned
  instruction to call existing tools, which is exactly the job description `AGENTS.md` and this step's own
  README give to skills (step 10) instead: a skill is model-loaded when needed, works the same way across
  clients, and isn't gated behind a client's slash-menu UI the way a prompt is. I kept it as a prompt only
  because that's what this step is testing; in a server I was actually shipping, I'd write this as a skill,
  not a prompt, and I'd say so instead of pretending the prompt is the right long-term choice.
- Nothing here should move to a different primitive — `create_note`/`delete_note` stay tools even though they
  now also fire a resource-list notification; the notification is a side effect of the tool, not a new
  resource or prompt.

## Practice

Practice: 1 D, 2 A, 3 B, 4 C, 5 D (did questions 1-5; didn't do 6-15)
(e.g. `Practice: 1 B, 2 D, 3 A, …`)

## Reflection

- What I learned: My Step 02 and Step 03 servers had tools with the same names, so Claude kept picking the Step 02 tools. I had to disconnect Step 02 so only Step 03 was left. Next time, I will use clearly different tool names or name the server in the prompt, so the client cannot pick the wrong one.
- What was hard, and how I got past it: I called prompts/get directly from PowerShell and found the real bug: an empty tag was being rejected, and I fixed it in the server. Claude helped me fix this error. The tag argument had a min 1 check, but claude.ai sends an empty string when the field is left blank, so it was rejected. I removed that check and added a transform that turns an empty string into undefined. Then I disconnected Step 02 so only Step 03 was left, ran the prompt again, and took my results.
- What I will learn next on my own: Next I want to learn authentication, so that each company or user can only see their own data. This is about data privacy: right now anyone with the URL can read every note.