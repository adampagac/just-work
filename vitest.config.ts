import * as path from 'path';
import { defineConfig } from 'vitest/config';

// Views import `vscode`; tests get a minimal stand-in so the real rendering code runs.
export default defineConfig({
  resolve: { alias: { vscode: path.resolve(__dirname, 'test/vscode-stub.ts') } },
  test: { setupFiles: ['test/setup-locale.ts'] },
});
