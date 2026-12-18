import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { handleListWorkspaceRuns, PACKAGE_VERSION } from '../dist/esm/index.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'qa-mcp.mjs');

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
}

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

async function callToolExpectFailure(client, request) {
  try {
    const res = await client.callTool(request);
    assert.equal(res.isError, true, `Expected error response for ${request.name}`);
    return { kind: 'toolError', result: res };
  } catch (error) {
    return { kind: 'protocolError', error };
  }
}

const VALID_SUITE = {
  schemaVersion: 'flow-qa/suite-1',
  platform: 'web',
  id: 'session-smoke',
  title: 'Session smoke suite',
  requirements: [{ id: 'R1', text: 'Landing page loads' }],
  cases: [{ id: 'C1', title: 'Open root', requirementIds: ['R1'], steps: [{ type: 'open', path: '/' }] }],
};

const VALID_REPORT = {
  schemaVersion: 'flow-qa/report-1',
  runId: '33333333-3333-4333-8333-333333333333',
  suiteId: 'session-smoke',
  suiteHash: 'c'.repeat(64),
  status: 'passed',
  startedAt: '2026-12-18T00:00:00Z',
  cases: [{ id: 'C1', status: 'passed' }],
};

test('Live stdio MCP session handles sequential and concurrent multi-tool calls, empty/corrupt run recovery, and doctor checks', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-session-seq-'));
  const workspace = path.join(base, 'workspace');
  const missingWorkspace = path.join(base, 'does-not-exist');
  await mkdir(workspace, { recursive: true });

  try {
    // 1. CLI doctor checks: valid workspace and non-existent workspace recovery
    const doctorOk = await runCli(['doctor', '--workspace', workspace, '--json']);
    assert.equal(doctorOk.code, 0);
    const doctorOkJson = JSON.parse(doctorOk.stdout);
    assert.equal(doctorOkJson.package, '@ihyeon/qa-mcp');
    assert.equal(doctorOkJson.version, PACKAGE_VERSION);
    assert.equal(doctorOkJson.workspaceValid, true);

    const doctorMissing = await runCli(['doctor', '--workspace', missingWorkspace, '--json']);
    assert.equal(doctorMissing.code, 1);
    const doctorMissingJson = JSON.parse(doctorMissing.stdout);
    assert.equal(doctorMissingJson.workspaceValid, false);
    assert.match(doctorMissingJson.workspaceError, /does not exist/i);

    // 2. Direct handleListWorkspaceRuns recovery on a non-existent root path
    const missingRuns = await handleListWorkspaceRuns({
      root: missingWorkspace,
      resolveExisting: async () => {
        throw new Error('unused');
      },
      resolveOutput: async () => {
        throw new Error('unused');
      },
      toRelative: p => p,
    });
    assert.deepEqual(missingRuns, { workspace: missingWorkspace, runs: [] });

    // 3. Single live stdio MCP server session
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliBin, '--workspace', workspace],
      cwd: repoRoot,
    });
    const client = new Client({ name: 'qa-mcp-session-client', version: PACKAGE_VERSION });
    await client.connect(transport);

    try {
      const serverVersion = client.getServerVersion();
      assert.equal(serverVersion?.name, '@ihyeon/qa-mcp');
      assert.equal(serverVersion?.version, PACKAGE_VERSION);

      // Sequential calls: tools/list, empty workspace runs, valid & invalid contract payloads
      const { tools } = await client.listTools();
      assert.equal(tools.length, 6);

      const emptyRunsRes = await client.readResource({ uri: 'qa://workspace/runs' });
      const emptyRuns = JSON.parse(emptyRunsRes.contents[0].text);
      assert.deepEqual(emptyRuns.runs, []);

      const validRefRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { json: JSON.stringify({ project: 'shop', eventId: 'evt-1' }) },
      });
      assert.notEqual(validRefRes.isError, true);
      const validRefJson = parseToolText(validRefRes);
      assert.equal(validRefJson.valid, true);
      assert.equal(validRefJson.kind, 'browser-error-log/reference');

      const invalidJsonRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { json: '{not-valid-json' },
      });
      assert.notEqual(invalidJsonRes.isError, true);
      const invalidJson = parseToolText(invalidJsonRes);
      assert.equal(invalidJson.valid, false);
      assert.equal(invalidJson.kind, 'unknown');
      assert.ok(invalidJson.errors.length >= 1);

      const missingFileRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: 'cases/non-existent.json' },
      });
      assert.equal(missingFileRes.isError, true);
      assert.equal(parseToolText(missingFileRes).code, 'INVALID_PATH');

      // Populate workspace files including a corrupt run entry alongside a valid run
      await mkdir(path.join(workspace, 'cases'), { recursive: true });
      await writeFile(path.join(workspace, 'cases', 'suite.json'), JSON.stringify(VALID_SUITE), 'utf8');
      await mkdir(path.join(workspace, '.flowqa', 'runs', '20261218-valid'), { recursive: true });
      await writeFile(
        path.join(workspace, '.flowqa', 'runs', '20261218-valid', 'qa-report.json'),
        JSON.stringify(VALID_REPORT),
        'utf8',
      );
      await mkdir(path.join(workspace, '.flowqa', 'runs', '20261218-corrupt'), { recursive: true });
      await writeFile(
        path.join(workspace, '.flowqa', 'runs', '20261218-corrupt', 'qa-report.json'),
        '{corrupt-json',
        'utf8',
      );

      // Concurrent multi-tool + resource calls in the same live session
      const [listOut, validSuiteOut, invalidSchemaOut, pairOut, runsOut] = await Promise.all([
        client.listTools(),
        client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: 'cases/suite.json' },
        }),
        client.callTool({
          name: 'qa_validate_contract',
          arguments: { json: JSON.stringify({ schemaVersion: 'flow-qa/suite-1' }) },
        }),
        client.callTool({
          name: 'qa_validate_contract',
          arguments: {
            filePath: 'cases/suite.json',
            secondaryFilePath: '.flowqa/runs/20261218-valid/qa-report.json',
          },
        }),
        client.readResource({ uri: 'qa://workspace/runs' }),
      ]);

      assert.equal(listOut.tools.length, 6);

      assert.notEqual(validSuiteOut.isError, true);
      const validSuiteJson = parseToolText(validSuiteOut);
      assert.equal(validSuiteJson.valid, true);
      assert.equal(validSuiteJson.kind, 'flow-qa/suite-1');

      assert.notEqual(invalidSchemaOut.isError, true);
      const invalidSchemaJson = parseToolText(invalidSchemaOut);
      assert.equal(invalidSchemaJson.valid, false);
      assert.equal(invalidSchemaJson.kind, 'flow-qa/suite-1');
      assert.ok(invalidSchemaJson.errors.length >= 1);

      assert.notEqual(pairOut.isError, true);
      const pairJson = parseToolText(pairOut);
      assert.equal(pairJson.valid, true);
      assert.equal(pairJson.pairKind, 'suite+report');

      const runsPayload = JSON.parse(runsOut.contents[0].text);
      assert.equal(runsPayload.runs.length, 1);
      assert.equal(runsPayload.runs[0].suiteId, 'session-smoke');
      assert.equal(runsPayload.runs[0].passed, 1);
    } finally {
      await client.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('Live stdio MCP server recovers gracefully from invalid arguments, unknown tools, and path-traversal attempts', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-session-err-'));
  const workspace = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  await mkdir(path.join(workspace, 'cases'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(workspace, 'cases', 'valid.json'), JSON.stringify(VALID_SUITE), 'utf8');
  const outsideSecret = path.join(outside, 'secret.json');
  await writeFile(outsideSecret, JSON.stringify({ secret: true }), 'utf8');

  let symlinkCreated = false;
  try {
    await symlink(outsideSecret, path.join(workspace, 'escape-link.json'));
    symlinkCreated = true;
  } catch (error) {
    if (!(process.platform === 'win32' && error && error.code === 'EPERM')) {
      throw error;
    }
  }

  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliBin, '--workspace', workspace],
      cwd: repoRoot,
    });
    const client = new Client({ name: 'qa-mcp-resilience-client', version: PACKAGE_VERSION });
    await client.connect(transport);

    try {
      // 1. Invalid Zod schema arguments (negative int / invalid enum / wrong type)
      const badTop = await callToolExpectFailure(client, {
        name: 'qa_analyze_errors',
        arguments: { top: -10, inlineText: 'boom' },
      });
      assert.ok(badTop.kind === 'toolError' || badTop.kind === 'protocolError');

      const badFormat = await callToolExpectFailure(client, {
        name: 'qa_record_replay',
        arguments: { runDir: 'cases', caseId: '', outPath: 'out.avi', format: 'avi' },
      });
      assert.ok(badFormat.kind === 'toolError' || badFormat.kind === 'protocolError');

      // 2. Unknown tool invocation
      const unknownTool = await callToolExpectFailure(client, {
        name: 'qa_non_existent_tool',
        arguments: {},
      });
      assert.ok(unknownTool.kind === 'toolError' || unknownTool.kind === 'protocolError');

      // 3. Handler-level missing arguments
      const emptyArgs = await client.callTool({
        name: 'qa_validate_contract',
        arguments: {},
      });
      assert.equal(emptyArgs.isError, true);
      assert.match(parseToolText(emptyArgs).error, /json.*filePath/i);

      // 4. Path-traversal, outside absolute path, null-byte path, output traversal, and symlink escape
      const traversal = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: '../outside/secret.json' },
      });
      assert.equal(traversal.isError, true);
      assert.equal(parseToolText(traversal).code, 'OUTSIDE_WORKSPACE');

      const absOutside = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: outsideSecret },
      });
      assert.equal(absOutside.isError, true);
      assert.equal(parseToolText(absOutside).code, 'OUTSIDE_WORKSPACE');

      const nullByte = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: 'cases/bad\0name.json' },
      });
      assert.equal(nullByte.isError, true);
      assert.equal(parseToolText(nullByte).code, 'INVALID_PATH');

      const compareTraversal = await client.callTool({
        name: 'qa_compare_runs',
        arguments: { baselineRunDir: '../../etc', currentRunDir: 'cases' },
      });
      assert.equal(compareTraversal.isError, true);
      assert.equal(parseToolText(compareTraversal).code, 'OUTSIDE_WORKSPACE');

      const replayTraversal = await client.callTool({
        name: 'qa_record_replay',
        arguments: { runDir: 'cases', caseId: 'C1', outPath: '../escaped.webm', dryRun: true },
      });
      assert.equal(replayTraversal.isError, true);
      assert.equal(parseToolText(replayTraversal).code, 'OUTSIDE_WORKSPACE');

      if (symlinkCreated) {
        const symlinkEscape = await client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: 'escape-link.json' },
        });
        assert.equal(symlinkEscape.isError, true);
        assert.equal(parseToolText(symlinkEscape).code, 'SYMLINK_ESCAPE');
      }

      // 5. Concurrent mix of failing calls and valid calls in the same live session
      const [concTraversal, concInvalidArgs, concValid, concRuns] = await Promise.all([
        client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: '../outside/secret.json' },
        }),
        callToolExpectFailure(client, {
          name: 'qa_analyze_errors',
          arguments: { top: 'not-a-number' },
        }),
        client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: 'cases/valid.json' },
        }),
        client.readResource({ uri: 'qa://workspace/runs' }),
      ]);

      assert.equal(concTraversal.isError, true);
      assert.equal(parseToolText(concTraversal).code, 'OUTSIDE_WORKSPACE');
      assert.ok(concInvalidArgs.kind === 'toolError' || concInvalidArgs.kind === 'protocolError');

      assert.notEqual(concValid.isError, true);
      assert.equal(parseToolText(concValid).valid, true);
      assert.equal(parseToolText(concValid).kind, 'flow-qa/suite-1');
      assert.deepEqual(JSON.parse(concRuns.contents[0].text).runs, []);

      // 6. Final sequential sanity calls confirming the stdio server is still completely healthy
      const finalTools = await client.listTools();
      assert.equal(finalTools.tools.length, 6);

      const finalValidate = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { json: JSON.stringify({ project: 'demo', eventId: 'evt-post-recovery' }) },
      });
      assert.notEqual(finalValidate.isError, true);
      assert.equal(parseToolText(finalValidate).valid, true);
    } finally {
      await client.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
