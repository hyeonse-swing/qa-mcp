import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceSandbox, safeChildEnv, SandboxError } from '../dist/esm/index.js';

async function withTempWorkspace(fn) {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-sandbox-'));
  const workspace = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  await mkdir(workspace, { recursive: true });
  await mkdir(outside, { recursive: true });
  try {
    await fn({ base, workspace, outside });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('sandbox resolves relative and nested paths inside workspace', async () => {
  await withTempWorkspace(async ({ workspace }) => {
    await mkdir(path.join(workspace, 'cases'), { recursive: true });
    const suitePath = path.join(workspace, 'cases', 'checkout.json');
    await writeFile(suitePath, '{"ok":true}\n', 'utf8');

    const sandbox = await createWorkspaceSandbox(workspace);
    const resolved = await sandbox.resolveExisting('cases/checkout.json');
    assert.equal(sandbox.toRelative(resolved), 'cases/checkout.json');

    const outResolved = await sandbox.resolveOutput('artifacts/out/video.webm');
    assert.equal(sandbox.toRelative(outResolved), 'artifacts/out/video.webm');
  });
});

test('sandbox blocks path traversal, outside absolute paths, and null bytes', async () => {
  await withTempWorkspace(async ({ workspace, outside }) => {
    const secretFile = path.join(outside, 'secret.txt');
    await writeFile(secretFile, 'secret\n', 'utf8');

    const sandbox = await createWorkspaceSandbox(workspace);

    await assert.rejects(
      () => sandbox.resolveExisting('../outside/secret.txt'),
      err => err instanceof SandboxError && err.code === 'OUTSIDE_WORKSPACE',
    );
    await assert.rejects(
      () => sandbox.resolveExisting(secretFile),
      err => err instanceof SandboxError && err.code === 'OUTSIDE_WORKSPACE',
    );
    await assert.rejects(
      () => sandbox.resolveOutput('../outside/escaped.json'),
      err => err instanceof SandboxError && err.code === 'OUTSIDE_WORKSPACE',
    );
    await assert.rejects(
      () => sandbox.resolveExisting('cases/bad\0name.json'),
      err => err instanceof SandboxError && err.code === 'INVALID_PATH',
    );
    await assert.rejects(
      () => sandbox.resolveExisting('   '),
      err => err instanceof SandboxError && err.code === 'INVALID_PATH',
    );
  });
});

test('sandbox blocks symlink escapes for existing files and output parents', async () => {
  await withTempWorkspace(async ({ workspace, outside }) => {
    const outsideFile = path.join(outside, 'secret.json');
    await writeFile(outsideFile, '{"secret":1}\n', 'utf8');

    const linkFile = path.join(workspace, 'linked.json');
    const linkDir = path.join(workspace, 'linked-dir');
    try {
      await symlink(outsideFile, linkFile);
      await symlink(outside, linkDir, 'dir');
    } catch (error) {
      if (process.platform === 'win32' && error && error.code === 'EPERM') {
        return;
      }
      throw error;
    }

    const sandbox = await createWorkspaceSandbox(workspace);

    await assert.rejects(
      () => sandbox.resolveExisting('linked.json'),
      err => err instanceof SandboxError && err.code === 'SYMLINK_ESCAPE',
    );
    await assert.rejects(
      () => sandbox.resolveOutput('linked-dir/new-subdir/report.json'),
      err => err instanceof SandboxError && err.code === 'SYMLINK_ESCAPE',
    );
  });
});

test('sandbox rejects missing or file workspace root', async () => {
  await withTempWorkspace(async ({ base, workspace }) => {
    const filePath = path.join(workspace, 'not-a-dir.txt');
    await writeFile(filePath, 'hi\n', 'utf8');

    await assert.rejects(
      () => createWorkspaceSandbox(path.join(base, 'does-not-exist')),
      err => err instanceof SandboxError && err.code === 'MISSING_WORKSPACE',
    );
    await assert.rejects(
      () => createWorkspaceSandbox(filePath),
      err => err instanceof SandboxError && err.code === 'MISSING_WORKSPACE',
    );
  });
});

test('safeChildEnv strips secret tokens while keeping runtime basics', () => {
  const base = path.join(tmpdir(), 'qa-mcp-child-env');
  const binDir = path.join(base, 'bin');
  const homeDir = path.join(base, 'home');
  const browserCache = path.join(base, 'browser-cache');
  const env = safeChildEnv({
    PATH: binDir,
    HOME: homeDir,
    NPM_TOKEN: 'npm_secret_value',
    GITHUB_TOKEN: 'ghp_secret_value',
    OPENAI_API_KEY: 'sk-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    PLAYWRIGHT_BROWSERS_PATH: browserCache,
    CUSTOM_SAFE_FLAG: '1',
  });

  assert.equal(env.PATH, binDir);
  assert.equal(env.HOME, homeDir);
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, browserCache);
  assert.equal(env.CUSTOM_SAFE_FLAG, '1');
  assert.equal(env.NPM_TOKEN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
});
