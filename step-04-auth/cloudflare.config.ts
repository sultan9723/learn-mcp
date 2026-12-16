import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-15",
		entrypoint: "src/index.ts",
		env: {
			NOTES: bindings.kv({
				id: "aa9b69a54571493faf07e0c6c2a76887",
			}),
		},
	},
});
