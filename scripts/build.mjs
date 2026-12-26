import { execFileSync } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const distDir = join(root, 'dist');
const cjsDir = join(distDir, 'cjs');
const compilerPackage = require.resolve('typescript/package.json');
const tscBin = resolve(dirname(compilerPackage), require(compilerPackage).bin.tsc);
const commonJsSources = join(distDir, '.cjs-src');
const commonJsPackage = '{"type":"commonjs"}\n';

function runTsc(config) {
  execFileSync(process.execPath, [tscBin, '-p', join(root, config)], {
    cwd: root,
    stdio: 'inherit',
  });
}

await rm(distDir, { recursive: true, force: true });
runTsc('tsconfig.esm.json');

// NodeNext uses the nearest package.json to choose each source file's format.
try {
  await cp(join(root, 'src'), commonJsSources, { recursive: true });
  await writeFile(join(commonJsSources, 'package.json'), commonJsPackage, 'utf8');
  runTsc('tsconfig.cjs.json');
} finally {
  await rm(commonJsSources, { recursive: true, force: true });
}
await mkdir(cjsDir, { recursive: true });
await writeFile(join(cjsDir, 'package.json'), commonJsPackage, 'utf8');
