import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const tscBin = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

function runTsc(config) {
  execFileSync(process.execPath, [tscBin, '-p', join(root, config)], {
    cwd: root,
    stdio: 'inherit',
  });
}

await rm(join(root, 'dist'), { recursive: true, force: true });
runTsc('tsconfig.esm.json');
runTsc('tsconfig.cjs.json');

await mkdir(join(root, 'dist', 'cjs'), { recursive: true });
await writeFile(join(root, 'dist', 'cjs', 'package.json'), '{\n  "type": "commonjs"\n}\n', 'utf8');
