# Bad tool vs good tools

`src/bad-design.ts` holds one deliberately bad tool, `notes`. It is never registered. `src/index.ts` holds the four good ones. The model never reads the code, only each tool's name, description, schema and annotations, so those are the whole interface.

| | Bad: `notes` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | One vague word that matches nothing a user says. Clients that search tools by the user's words (claude.ai does) may never pick it | Verb + noun that a user would say: "list my notes", "delete that note" |
| **Description** | None, so the model guesses what it does and when to use it | Says what it does, when to use it, and what to call first (`list_notes` to find an id) |
| **Input schema** | `action: string` and `data: any`. "remove", "del" or a typo all pass and fail later | Required fields, UUID ids, length limits (title 120, body 4000), a `category` enum, `limit` 1 to 50. Bad calls fail before any work is done |
| **Granularity** | One tool does list and delete, so both share one schema and one set of annotations | One tool per job, each with its own schema and hints |
| **Annotations** | None, so the host can't tell a read from a delete and can't ask before deleting | Reads are `readOnlyHint`; `delete_note` is `destructiveHint`, so Claude and ChatGPT can ask the user first |
| **Output** | Raw JSON string of every key at once | `structuredContent` matching an `outputSchema`, plus a short text summary; `list_notes` pages with a cursor and returns summaries only |
| **Errors** | `throw new Error("ERR_BAD_ACTION")`, and a delete of a missing note says "ok" | `isError: true` with what went wrong and what to do next ("call list_notes…") |
| **Untrusted text** | Returned as is | Note text is wrapped and labelled as user data, not instructions |

**Why the good version gets called correctly more often.** The model picks a tool by matching the user's words to names and descriptions, then fills in the arguments from the schema. Specific names and descriptions make the right tool the obvious match. A tight schema turns a wrong argument into an immediate, readable error instead of a wrong action. Separate tools with honest annotations let the host put a confirmation in front of the one dangerous call. And recoverable errors let the model fix its own mistake on the next call rather than telling the user the server is broken.
