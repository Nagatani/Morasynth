import { mkdirSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const candidates = [
  join(root, 'node_modules', 'kuromoji', 'dict'),
  join(root, 'apps', 'studio', 'node_modules', 'kuromoji', 'dict'),
];

const srcDir = candidates.find((p) => existsSync(p));
if (!srcDir) {
  console.error('kuromoji dict directory not found. Run npm install first.');
  process.exit(1);
}

const destDir = join(root, 'apps', 'studio', 'public', 'dict');
mkdirSync(destDir, { recursive: true });

const files = readdirSync(srcDir).filter((f) => f.endsWith('.dat.gz'));
for (const file of files) {
  copyFileSync(join(srcDir, file), join(destDir, file));
}
console.log(`Copied ${files.length} IPADIC dictionary files to ${destDir}`);
