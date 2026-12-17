import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PACKAGE_VERSION } from '../dist/esm/index.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'qa-mcp.mjs');

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: repoRoot,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    };
  }
}

test('CLI prints version and help', async () => {
  const v1 = await runCli(['--version']);
  assert.equal(v1.code, 0);
  assert.equal(v1.stdout.trim(), PACKAGE_VERSION);

  const v2 = await runCli(['-v']);
  assert.equal(v2.code, 0);
  assert.equal(v2.stdout.trim(), PACKAGE_VERSION);

  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /@ihyeon\/qa-mcp/);
  assert.match(help.stdout, /qa_validate_contract/);
});

test('CLI doctor reports workspace validity and optional package status', async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'qa-mcp-cli-doc-'));
  try {
    const jsonRes = await runCli(['doctor', '--workspace', tmp, '--json']);
    assert.equal(jsonRes.code, 0);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.package, '@ihyeon/qa-mcp');
    assert.equal(parsed.version, PACKAGE_VERSION);
    assert.equal(parsed.workspaceValid, true);
    assert.deepEqual(parsed.builtInTools, ['qa_validate_contract']);
    assert.equal(parsed.optionalPackages.length, 4);

    const textRes = await runCli(['doctor', '--workspace', tmp]);
    assert.equal(textRes.code, 0);
    assert.match(textRes.stdout, /Workspace:/);
    assert.match(textRes.stdout, /Optional @ihyeon peer packages:/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('CLI init-config outputs valid snippets for claude, codex, antigravity, and generic', async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'qa-mcp-cli-cfg-'));
  try {
    for (const client of ['claude', 'antigravity', 'generic']) {
      const res = await runCli(['init-config', '--client', client, '--workspace', tmp]);
      assert.equal(res.code, 0);
      const parsed = JSON.parse(res.stdout);
      assert.ok(parsed.mcpServers['ihyeon-qa']);
      assert.equal(parsed.mcpServers['ihyeon-qa'].command, 'npx');
      assert.ok(parsed.mcpServers['ihyeon-qa'].args.includes(tmp));
    }

    const codexRes = await runCli(['init-config', '--client', 'codex', '--workspace', tmp]);
    assert.equal(codexRes.code, 0);
    assert.match(codexRes.stdout, /\[mcp_servers\.ihyeon_qa\]/);
    assert.match(codexRes.stdout, /command = "npx"/);

    const badClient = await runCli(['init-config', '--client', 'unknown-client']);
    assert.equal(badClient.code, 2);
    assert.match(badClient.stderr, /Unknown --client/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('CLI exits with code 2 on unknown command or missing workspace value', async () => {
  const unknown = await runCli(['bogus-cmd']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown command/);

  const missingVal = await runCli(['doctor', '--workspace']);
  assert.equal(missingVal.code, 2);
  assert.match(missingVal.stderr, /Missing value for --workspace/);
});
