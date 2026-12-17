import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// readD1Migrations runs here, in Node, because the tests themselves run inside
// workerd and can't read ./migrations from disk. The parsed migrations are
// handed to the test Worker as a plain binding (TEST_MIGRATIONS), and
// test/helpers/d1.ts applies them to the DATABASE binding before each test.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
  };
});
