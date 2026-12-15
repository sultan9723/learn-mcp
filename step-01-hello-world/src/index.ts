import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Called once for EVERY request. Builds a fresh server each time.
function buildServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Say hello to a person by name. Use this when the user asks to greet, welcome or say hi to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet (1 to 100 characters)"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get time",
      description:
        "Get the current date and time. Use this when the user asks what time or date it is. Defaults to Pakistan time (Asia/Karachi).",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("An IANA timezone name such as Asia/Karachi or Europe/London"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "Asia/Karachi";
      try {
        const text = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        return { content: [{ type: "text", text: `${text} (${zone})` }] };
      } catch (error) {
        // Only an unknown timezone is the caller's mistake; anything else is a real bug.
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [
            { type: "text", text: `Unknown timezone "${zone}". Use a name like Asia/Karachi.` },
          ],
        };
      }
    },
  );

  return server;
}

// Created once when the Worker starts. It serves /mcp.
const mcpHandler = createMcpHandler(buildServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;