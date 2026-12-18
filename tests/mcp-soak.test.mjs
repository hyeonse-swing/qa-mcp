import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PACKAGE_VERSION } from '../dist/esm/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'qa-mcp.mjs');

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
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

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && error.code === 'ESRCH') {
      return false;
    }
    return true;
  }
}

async function waitForProcessExit(pid, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return !isProcessAlive(pid);
}

const VALID_SUITE = {
  schemaVersion: 'flow-qa/suite-1',
  platform: 'web',
  id: 'soak-suite',
  title: 'Soak test suite',
  requirements: [{ id: 'R1', text: 'Landing page responds' }],
  cases: [{ id: 'C1', title: 'Open root', requirementIds: ['R1'], steps: [{ type: 'open', path: '/' }] }],
};

const VALID_REPORT = {
  schemaVersion: 'flow-qa/report-1',
  runId: '44444444-4444-4444-8444-444444444444',
  suiteId: 'soak-suite',
  suiteHash: 'd'.repeat(64),
  status: 'passed',
  startedAt: '2026-12-18T00:00:00Z',
  cases: [{ id: 'C1', status: 'passed' }],
};

test('50-call high-concurrency stdio soak handles >10 MiB oversize guards, mixed errors, and clean child shutdown', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-soak-'));
  const workspace = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  await mkdir(path.join(workspace, 'cases'), { recursive: true });
  await mkdir(path.join(workspace, '.flowqa', 'runs', '20261218-soak'), { recursive: true });
  await mkdir(outside, { recursive: true });

  const outsideSecret = path.join(outside, 'secret.json');
  await writeFile(outsideSecret, JSON.stringify({ secret: true }), 'utf8');
  await writeFile(path.join(workspace, 'cases', 'suite.json'), JSON.stringify(VALID_SUITE), 'utf8');
  await writeFile(
    path.join(workspace, '.flowqa', 'runs', '20261218-soak', 'qa-report.json'),
    JSON.stringify(VALID_REPORT),
    'utf8',
  );

  // Create a >10 MiB JSON file in workspace to exercise file-size guard before reading.
  const oversizeBytes = 10 * 1024 * 1024 + 64 * 1024;
  const oversizeJson = `{"project":"shop","eventId":"evt-big","pad":"${'a'.repeat(oversizeBytes)}"}`;
  await writeFile(path.join(workspace, 'cases', 'oversize.json'), oversizeJson, 'utf8');

  let childPid = null;
  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliBin, '--workspace', workspace],
      cwd: repoRoot,
    });
    const client = new Client({ name: 'qa-mcp-soak-client', version: PACKAGE_VERSION });
    await client.connect(transport);
    childPid = transport.pid;
    assert.ok(typeof childPid === 'number' && childPid > 0, 'Expected live child process PID');

    let completedCalls = 0;

    try {
      // Wave 1 (3 sequential calls): Oversize >10 MiB payload guards (inline JSON, workspace file, inlineText)
      const oversizeInlineRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { json: oversizeJson },
      });
      completedCalls += 1;
      assert.notEqual(oversizeInlineRes.isError, true);
      const oversizeInlineParsed = parseToolText(oversizeInlineRes);
      assert.equal(oversizeInlineParsed.valid, false);
      assert.match(oversizeInlineParsed.summary, /10 MiB/i);

      const oversizeFileRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: 'cases/oversize.json' },
      });
      completedCalls += 1;
      assert.equal(oversizeFileRes.isError, true);
      assert.match(parseToolText(oversizeFileRes).error, /10 MiB/i);

      const oversizeAnalyzeRes = await client.callTool({
        name: 'qa_analyze_errors',
        arguments: { inlineText: oversizeJson },
      });
      completedCalls += 1;
      assert.equal(oversizeAnalyzeRes.isError, true);
      assert.match(parseToolText(oversizeAnalyzeRes).error, /10 MiB/i);

      // Wave 2 (3 concurrent batches x 15 mixed calls = 45 calls):
      // Interleave valid calls, invalid contracts, path traversal, Zod errors, unknown tools, and resources.
      for (let wave = 0; wave < 3; wave += 1) {
        const results = await Promise.all([
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { json: JSON.stringify({ project: 'shop', eventId: `evt-${wave}-1` }) },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { filePath: 'cases/suite.json' },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: {
              filePath: 'cases/suite.json',
              secondaryFilePath: '.flowqa/runs/20261218-soak/qa-report.json',
            },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { json: '{broken-json' },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { json: JSON.stringify({ schemaVersion: 'flow-qa/suite-1' }) },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { filePath: '../outside/secret.json' },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { filePath: outsideSecret },
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { filePath: 'cases/bad\0name.json' },
          }),
          client.callTool({
            name: 'qa_compare_runs',
            arguments: { baselineRunDir: '../../etc', currentRunDir: 'cases' },
          }),
          client.callTool({
            name: 'qa_record_replay',
            arguments: { runDir: 'cases', caseId: 'C1', outPath: '../escaped.webm', dryRun: true },
          }),
          callToolExpectFailure(client, {
            name: 'qa_analyze_errors',
            arguments: { top: -1, inlineText: 'boom' },
          }),
          callToolExpectFailure(client, {
            name: 'qa_unknown_soak_tool',
            arguments: {},
          }),
          client.callTool({
            name: 'qa_validate_contract',
            arguments: { filePath: 'cases/missing.json' },
          }),
          client.readResource({ uri: 'qa://workspace/runs' }),
          client.listTools(),
        ]);

        completedCalls += results.length;

        assert.equal(parseToolText(results[0]).valid, true);
        assert.equal(parseToolText(results[0]).kind, 'browser-error-log/reference');

        assert.equal(parseToolText(results[1]).valid, true);
        assert.equal(parseToolText(results[1]).kind, 'flow-qa/suite-1');

        assert.equal(parseToolText(results[2]).valid, true);
        assert.equal(parseToolText(results[2]).pairKind, 'suite+report');

        assert.equal(parseToolText(results[3]).valid, false);
        assert.equal(parseToolText(results[4]).valid, false);

        assert.equal(results[5].isError, true);
        assert.equal(parseToolText(results[5]).code, 'OUTSIDE_WORKSPACE');

        assert.equal(results[6].isError, true);
        assert.equal(parseToolText(results[6]).code, 'OUTSIDE_WORKSPACE');

        assert.equal(results[7].isError, true);
        assert.equal(parseToolText(results[7]).code, 'INVALID_PATH');

        assert.equal(results[8].isError, true);
        assert.equal(parseToolText(results[8]).code, 'OUTSIDE_WORKSPACE');

        assert.equal(results[9].isError, true);
        assert.equal(parseToolText(results[9]).code, 'OUTSIDE_WORKSPACE');

        assert.ok(results[10].kind === 'toolError' || results[10].kind === 'protocolError');
        assert.ok(results[11].kind === 'toolError' || results[11].kind === 'protocolError');

        assert.equal(results[12].isError, true);
        assert.equal(parseToolText(results[12]).code, 'INVALID_PATH');

        const runsPayload = JSON.parse(results[13].contents[0].text);
        assert.equal(runsPayload.runs.length, 1);
        assert.equal(runsPayload.runs[0].suiteId, 'soak-suite');

        assert.equal(results[14].tools.length, 6);
      }

      // Wave 3 (3 final sequential calls): verify full post-soak server health (total >= 50 calls)
      const finalList = await client.listTools();
      completedCalls += 1;
      assert.equal(finalList.tools.length, 6);

      const finalValidate = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { json: JSON.stringify({ project: 'shop', eventId: 'evt-final-ok' }) },
      });
      completedCalls += 1;
      assert.notEqual(finalValidate.isError, true);
      assert.equal(parseToolText(finalValidate).valid, true);

      const finalRuns = await client.readResource({ uri: 'qa://workspace/runs' });
      completedCalls += 1;
      assert.equal(JSON.parse(finalRuns.contents[0].text).runs.length, 1);

      assert.ok(completedCalls >= 50, `Expected at least 50 calls, ran ${completedCalls}`);
    } finally {
      await client.close();
    }

    // Confirm the stdio server child process exited cleanly with no orphan process left behind.
    const exited = await waitForProcessExit(childPid);
    assert.equal(exited, true, `Expected MCP server child process (pid ${childPid}) to exit cleanly after client.close()`);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
