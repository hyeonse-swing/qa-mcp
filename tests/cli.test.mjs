import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  buildClientConfigSnippet,
  isSupportedMcpClient,
  PACKAGE_VERSION,
  SUPPORTED_MCP_CLIENTS,
} from '../dist/esm/index.js';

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
  assert.match(help.stdout, /qa_measure_perf/);
  assert.match(help.stdout, /qa_check_bridge_timeline/);
  assert.match(help.stdout, /qa_check_a11y/);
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
    assert.deepEqual(parsed.builtInTools, ['qa_validate_contract', 'qa_check_bridge_timeline']);
    assert.equal(parsed.optionalPackages.length, 7);
    const peerNames = parsed.optionalPackages.map(p => p.packageName);
    assert.ok(peerNames.includes('@ihyeon/perf-median'));
    assert.ok(peerNames.includes('@ihyeon/webview-bridge-mock'));
    assert.ok(peerNames.includes('@ihyeon/a11y-gate'));

    const textRes = await runCli(['doctor', '--workspace', tmp]);
    assert.equal(textRes.code, 0);
    assert.match(textRes.stdout, /Workspace:/);
    assert.match(textRes.stdout, /Optional @ihyeon peer packages:/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('CLI init-config outputs parseable schema-valid configs for all supported MCP clients and rejects invalid clients', async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'qa-mcp-cli-cfg-'));
  const expectedWorkspace = path.resolve(tmp);
  const expectedArgs = ['-y', '@ihyeon/qa-mcp', '--workspace', expectedWorkspace];

  try {
    // Programmatic export parity check
    assert.deepEqual([...SUPPORTED_MCP_CLIENTS], [
      'claude-desktop',
      'claude-code',
      'cursor',
      'codex',
      'vscode',
      'antigravity',
      'claude',
      'generic',
    ]);
    assert.equal(isSupportedMcpClient('vscode'), true);
    assert.equal(isSupportedMcpClient('cursor'), true);
    assert.equal(isSupportedMcpClient('claude-desktop'), true);
    assert.equal(isSupportedMcpClient('claude-code'), true);
    assert.equal(isSupportedMcpClient('unknown-client'), false);

    // 1. Standard mcpServers JSON clients
    for (const client of ['claude-desktop', 'cursor', 'antigravity', 'claude', 'generic']) {
      const res = await runCli(['init-config', '--client', client, '--workspace', tmp]);
      assert.equal(res.code, 0, `Expected exit 0 for ${client}, got stderr: ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.ok(parsed.mcpServers && parsed.mcpServers['ihyeon-qa']);
      assert.equal(parsed.mcpServers['ihyeon-qa'].command, 'npx');
      assert.deepEqual(parsed.mcpServers['ihyeon-qa'].args, expectedArgs);

      const apiRes = buildClientConfigSnippet(client, tmp);
      assert.equal(apiRes.format, 'json');
      assert.equal(apiRes.snippet, res.stdout);
    }

    // 2. Claude Code (.mcp.json) includes explicit type: "stdio"
    const claudeCodeRes = await runCli(['init-config', '--client', 'claude-code', '--workspace', tmp]);
    assert.equal(claudeCodeRes.code, 0);
    const claudeCodeParsed = JSON.parse(claudeCodeRes.stdout);
    assert.equal(claudeCodeParsed.mcpServers['ihyeon-qa'].type, 'stdio');
    assert.equal(claudeCodeParsed.mcpServers['ihyeon-qa'].command, 'npx');
    assert.deepEqual(claudeCodeParsed.mcpServers['ihyeon-qa'].args, expectedArgs);

    // 3. VS Code (.vscode/mcp.json) uses top-level "servers" + type: "stdio"
    const vscodeRes = await runCli(['init-config', '--client', 'vscode', '--workspace', tmp]);
    assert.equal(vscodeRes.code, 0);
    const vscodeParsed = JSON.parse(vscodeRes.stdout);
    assert.equal(vscodeParsed.mcpServers, undefined);
    assert.ok(vscodeParsed.servers && vscodeParsed.servers['ihyeon-qa']);
    assert.equal(vscodeParsed.servers['ihyeon-qa'].type, 'stdio');
    assert.equal(vscodeParsed.servers['ihyeon-qa'].command, 'npx');
    assert.deepEqual(vscodeParsed.servers['ihyeon-qa'].args, expectedArgs);

    // 4. Codex CLI (TOML)
    const codexRes = await runCli(['init-config', '--client', 'codex', '--workspace', tmp]);
    assert.equal(codexRes.code, 0);
    const codexLines = codexRes.stdout.trim().split(/\r?\n/);
    assert.equal(codexLines[0], '[mcp_servers.ihyeon_qa]');
    assert.equal(codexLines[1], 'command = "npx"');
    assert.ok(codexLines[2].startsWith('args = '));
    const parsedTomlArgs = JSON.parse(codexLines[2].slice('args = '.length));
    assert.deepEqual(parsedTomlArgs, expectedArgs);

    // 5. Default --client (omitted) preserves backwards-compatible generic JSON output
    const defaultRes = await runCli(['init-config', '--workspace', tmp]);
    assert.equal(defaultRes.code, 0);
    const defaultParsed = JSON.parse(defaultRes.stdout);
    assert.deepEqual(defaultParsed.mcpServers['ihyeon-qa'].args, expectedArgs);

    // 6. Invalid client name and missing value return exit code 2 + clear usage error
    const badClient = await runCli(['init-config', '--client', 'unknown-client']);
    assert.equal(badClient.code, 2);
    assert.match(badClient.stderr, /Unknown --client "unknown-client"/);
    assert.match(badClient.stderr, /claude-desktop/);
    assert.match(badClient.stderr, /vscode/);

    const missingClientVal = await runCli(['init-config', '--client']);
    assert.equal(missingClientVal.code, 2);
    assert.match(missingClientVal.stderr, /Missing value for --client/);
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
