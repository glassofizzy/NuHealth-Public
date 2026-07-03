import { defineConfig } from "vitest/config";
import path from "path";
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname),
      // Next.js's `server-only` is a build-time virtual module and isn't resolvable
      // under vitest's node env. Stub it so server-side modules (lib/vaccineDb.ts)
      // can be imported in unit tests.
      "server-only": path.resolve(__dirname, "test-stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // All DB test files share /tmp/tide-test.db — run sequentially to avoid
    // beforeEach cleanup in one file deleting rows created by another.
    fileParallelism: false,
    env: { TEST_DB_PATH: "/tmp/tide-test.db" },
  },
});
