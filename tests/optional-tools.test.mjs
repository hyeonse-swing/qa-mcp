import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  inspectOptionalTools,
  loadOptionalPackage,
  OptionalPackageMissingError,
  resolveOptionalPackagePath,
} from '../dist/esm/index.js';

test('missing optional peer throws OptionalPackageMissingError with install hint', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-mcp-opt-missing-'));
  try {
    assert.equal(resolveOptionalPackagePath('@ihyeon/error-to-test', dir), null);

    await assert.rejects(
      () => loadOptionalPackage('@ihyeon/error-to-test', dir),
      err =>
        err instanceof OptionalPackageMissingError &&
        err.packageName === '@ihyeon/error-to-test' &&
        err.installCommand === 'npm install @ihyeon/error-to-test',
    );

    const status = inspectOptionalTools(dir);
    assert.equal(status.length, 4);
    assert.ok(status.every(item => item.installed === false));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolves and loads workspace-local optional peer package', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-mcp-opt-local-'));
  try {
    const pkgDir = path.join(dir, 'node_modules', '@ihyeon', 'error-to-test');
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@ihyeon/error-to-test',
        version: '0.5.99',
        main: './index.cjs',
      }),
      'utf8',
    );
    await writeFile(
      path.join(pkgDir, 'index.cjs'),
      'exports.analyzeErrors = () => ({ schemaVersion: "error-to-test/analysis-1", groups: [], candidates: [], warnings: [] });\n',
      'utf8',
    );

    const resolved = resolveOptionalPackagePath('@ihyeon/error-to-test', dir);
    assert.ok(resolved && resolved.entry.endsWith('index.cjs'));
    assert.equal(resolved.version, '0.5.99');

    const mod = await loadOptionalPackage('@ihyeon/error-to-test', dir);
    assert.equal(typeof mod.analyzeErrors, 'function');

    const status = inspectOptionalTools(dir);
    const ett = status.find(s => s.packageName === '@ihyeon/error-to-test');
    assert.ok(ett);
    assert.equal(ett.installed, true);
    assert.equal(ett.version, '0.5.99');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
