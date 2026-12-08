import { defineConfig } from "vitest/config";

// Projects (node for core/server, jsdom for web) are declared in vitest.workspace.ts.
export default defineConfig({
  test: { workspace: "vitest.workspace.ts" },
});
