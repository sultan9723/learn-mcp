**Live MCP URL:** https://learn-mcp-step-01.sultan-malik9723.workers.dev/mcp

# Step 01: Hello World MCP server

Two tools, `greet` and `get_time`, on a stateless Cloudflare Worker (`learn-mcp-step-01`).
Works in Claude (`claude.png`) and ChatGPT (`chatgpt.png`).

## Run it locally
    cd step-01-hello-world
    npm install
    npm run dev          # server at http://127.0.0.1:8787/mcp
    npx @modelcontextprotocol/inspector   # add it as a Streamable HTTP server

## Test it
    npm run typecheck    # wrangler types && tsc
    npm test             # 20 concurrent greet calls keep their own names; blank or 101-character names are rejected; an unknown timezone is a recoverable error

## Deploy it
    npx wrangler login   # once
    npm run deploy       # prints the workers.dev URL; add /mcp for clients

## Design notes
- `createMcpHandler` is created once; its factory `buildServer` makes a fresh `McpServer` on every request, so nothing about a request is kept in module scope.
- `compatibility_date` is set in UTC. A local date ahead of UTC is rejected as "in the future".
- `get_time` defaults to Asia/Karachi and returns a clear error for unknown timezones.

## Practice questions
Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C

## Reflection
- What I learned:I learned that fresh server per request means that the server doesn't remember anything from the last request , but keeping each user's data separate needs authentication 
- What was hard and how I got past it:Wrangler failed on Windows with "write EOF" when generating types, and I fixed it by installing the Microsoft Visual C++ Redistributable and restarting my computer.
- What I will learn next on my own:Next I want to learn how to write better tool descriptions, because I saw the model choose between greet and get_time only from their descriptions