import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // Coverage is enforced only on the trust-critical pure functions.
      // db.ts/supabase.ts/tz.ts are integration glue tested in the browser
      // against real Supabase, not in unit tests.
      include: [
        "src/lib/glucose-math.ts",
        "src/lib/csv-parser.ts",
        "src/lib/analytics.ts",
        "src/lib/agent-context.ts",
      ],
      thresholds: { lines: 100, functions: 100, branches: 90, statements: 100 },
    },
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
