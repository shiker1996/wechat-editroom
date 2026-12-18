import { createRequire } from 'node:module';
import path from 'node:path';

// Only check startup imports and the existing Markdown prerequisite. Optional tools report separately.
export function missingStartupDependencies(root) {
  const local = createRequire(path.resolve(root, 'server.mjs'));
  return ['markdown-it', 'pngjs', 'puppeteer', 'unzipper'].filter(name => {
    try {
      local.resolve(name);
      return false;
    } catch {
      return true;
    }
  });
}
