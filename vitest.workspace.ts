import { defineWorkspace } from "vitest/config";

export default defineWorkspace([
  {
    test: {
      name: "node",
      root: ".",
      include: ["packages/*/test/**/*.test.ts", "apps/server/test/**/*.test.ts"],
      environment: "node",
    },
  },
  {
    esbuild: { jsx: "automatic" },
    test: {
      name: "web",
      root: ".",
      include: ["apps/web/src/**/*.test.tsx"],
      environment: "jsdom",
      setupFiles: ["apps/web/src/test/setup.ts"],
      restoreMocks: true,
    },
  },
]);
