import { defineConfig } from "vitest/config";
import path from "path";
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname),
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
