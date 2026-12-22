import { defineConfig } from "vitest/config";

// npm run screenshots: the README pictures, not part of `npm test`
export default defineConfig({
  test: {
    include: ["scripts/screenshots/*.shots.ts"],
    testTimeout: 180000,
  },
});
