import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const srcFile = join(root, 'packages', 'core', 'dist', 'morasynth.umd.js');

if (!existsSync(srcFile)) {
  console.error('packages/core/dist/morasynth.umd.js not found. Run npm run build:core first.');
  process.exit(1);
}

const destDir = join(root, 'apps', 'studio', 'public', 'lib');
mkdirSync(destDir, { recursive: true });
copyFileSync(srcFile, join(destDir, 'morasynth.umd.js'));
console.log(`Copied morasynth.umd.js to ${destDir}`);
