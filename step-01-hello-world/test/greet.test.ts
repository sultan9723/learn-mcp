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