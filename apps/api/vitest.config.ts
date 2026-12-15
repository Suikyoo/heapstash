import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/globalSetup.ts"],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Test files share one Postgres and one SFTP container; each file gets its own database and remote folder.
    fileParallelism: false,
  },
});
