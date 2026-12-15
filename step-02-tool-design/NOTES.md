# Step 02: Designing Good Tools

https://learn-mcp-step-02.sultan-malik9723.workers.dev/mcp

Four notes tools on a stateless Cloudflare Worker (`learn-mcp-step-02`), stored in Workers KV (binding `NOTES`).
Works in Claude (`claude.png`) and ChatGPT (`chatgpt.png`).

## Tools
- `list_notes`: pages of short summaries with a cursor (read-only)
- `get_note`: full text of one note, labelled as data, not instructions (read-only)
- `create_note`: title, body, category (`call`, `meeting`, `follow_up`, `general`)
- `delete_note`: permanent delete (`destructiveHint`, so the host can ask first)

Every tool returns `structuredContent` matching an `outputSchema`, plus a short text summary. Missing notes and bad input give clear, recoverable errors. See `DESIGN.md` for the bad-vs-good comparison (`src/bad-design.ts`).

## Set up KV and deploy (once)
    cd step-02-tool-design
    npx wrangler kv namespace create learn-mcp-step-02-notes
    # put the printed id into wrangler.jsonc: "kv_namespaces": [{ "binding": "NOTES", "id": "<id>" }]
    npm run deploy

## Test it
    npm run typecheck    # wrangler types && tsc
    npm test             # 7 tests: tool list and annotations, KV round trip, paging, errors, bad input

## Tool-selection prompts (no tool names)
1. "Write down that I called Ali at Karachi Foods and he wants a price list on Friday." → `create_note`
2. "What notes do I have?" → `list_notes`
3. "What exactly did I write about Karachi Foods?" → `list_notes`, then `get_note`
4. "Remind me to follow up with Sara at Lahore Traders next week about the invoice." → `create_note` (category `follow_up`)
5. "Remove the Karachi Foods note, I don't need it anymore." → `list_notes`, then `delete_note` (host should ask first)

## Practice questions
Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D (did questions 1-10; didn't do 11-15)

## Reflection
- What I learned: I learned that the name and description help the model pick the right tool and and that a strict schema rejects bad input, like a wrong category, before it reaches my code .
- What was hard and how I got past it:The hard part was understanding prompt injection, where a note can trick the model into following its text. I fixed it by treating note text as data, and I tested it.
- What I will learn next on my own:Next I want to learn how people will actually use my tools, so I'll start with resources and prompts in Step 3.
