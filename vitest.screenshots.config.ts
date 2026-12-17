import * as path from 'path';
import { defineConfig } from 'vitest/config';

// npm run screenshots: renders the README images (scripts/screenshots.ts), not part of npm test.
export default defineConfig({
  resolve: { alias: { vscode: path.resolve(__dirname, 'test/vscode-stub.ts') } },
  test: { include: ['scripts/screenshots.ts'], testTimeout: 60_000 },
});
