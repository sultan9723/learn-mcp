import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

async function callGreet(name: string, id: number) {
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "greet", arguments: { name } },
      }),
    }),
  );
  return { status: response.status, text: await response.text() };
}

it("keeps 20 concurrent greet calls separate", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `person-${i}`);
  const results = await Promise.all(names.map((n, i) => callGreet(n, i + 1)));

  results.forEach((result, i) => {
    expect(result.status).toBe(200);
    expect(result.text).toContain(`Hello, ${names[i]}!`);
    names.forEach((other, j) => {
      if (j !== i) expect(result.text).not.toContain(`Hello, ${other}!`);
    });
  });
});

async function callTool(name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(dataLine ? dataLine.slice(5) : text);
}

it.each([{ name: "   " }, { name: "x".repeat(101) }, {}])(
  "rejects a bad greet name: %j",
  async (args) => {
    const message = await callTool("greet", args);
    expect(message.error ?? message.result?.isError).toBeTruthy();
  },
);

it("returns a recoverable error for an unknown timezone", async () => {
  const message = await callTool("get_time", { timezone: "Not/AZone" });
  expect(message.result.isError).toBe(true);
  expect(message.result.content[0].text).toContain("Asia/Karachi");
});
