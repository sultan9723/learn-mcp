// A DELIBERATELY BAD version of the notes tools, kept only for comparison
// with src/index.ts (see DESIGN.md). It is never registered or deployed:
// nothing imports this file. Don't copy it.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "notes", // vague: doesn't say what it does, and matches no words a user says
    {
      // no title, no description: the model has to guess
      inputSchema: z.object({
        action: z.string(), // any string: "remove", "del", "DELETE!" all pass
        data: z.any().optional(), // anything at all
      }),
      // no annotations: the host can't tell a read from a delete
    },
    async ({ action, data }) => {
      // One tool does everything, so a list and a delete share one schema.
      if (action === "list") {
        const page = await kv.list({ prefix: "note:" });
        // Dumps every key at once, as a raw JSON string.
        return { content: [{ type: "text", text: JSON.stringify(page.keys) }] };
      }
      if (action === "delete") {
        await kv.delete(`note:${String(data)}`);
        return { content: [{ type: "text", text: "ok" }] }; // even if nothing existed
      }
      // An opaque error the model can't recover from.
      throw new Error("ERR_BAD_ACTION");
    },
  );
}
