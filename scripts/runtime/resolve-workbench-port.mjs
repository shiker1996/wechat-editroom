import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig } from '../../server/platform/core/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { port } = loadConfig(root, { configRoot: process.env.WORKBENCH_CONFIG_ROOT || root });
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Workbench port must be an integer between 1 and 65535.');
}
console.log(port);
