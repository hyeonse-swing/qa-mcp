import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createQaMcpServer } from '../dist/esm/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'qa-mcp.mjs');

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
}

test('In-memory MCP server exposes 9 tools, workspace resource, sandboxing, and optional-peer errors', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-e2e-mem-'));
  try {
    const suite = {
      schemaVersion: 'flow-qa/suite-1',
      platform: 'web',
      id: 'checkout',
      title: 'Checkout flow',
      requirements: [{ id: 'R1', text: 'Checkout works' }],
      cases: [{ id: 'C1', title: 'Open', requirementIds: ['R1'], steps: [{ type: 'open', path: '/' }] }],
    };
    const report = {
      schemaVersion: 'flow-qa/report-1',
      runId: '22222222-2222-4222-8222-222222222222',
      suiteId: 'checkout',
      suiteHash: 'b'.repeat(64),
      status: 'passed',
      startedAt: '2026-12-16T00:00:00Z',
      cases: [{ id: 'C1', status: 'passed' }],
    };

    await mkdir(path.join(workspace, 'cases'), { recursive: true });
    await writeFile(path.join(workspace, 'cases', 'checkout.json'), JSON.stringify(suite), 'utf8');
    await mkdir(path.join(workspace, '.flowqa', 'runs', '20261216-run1'), { recursive: true });
    await writeFile(
      path.join(workspace, '.flowqa', 'runs', '20261216-run1', 'qa-report.json'),
      JSON.stringify(report),
      'utf8',
    );

    const { server } = await createQaMcpServer({ workspace });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-test-client', version: '0.1.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const { tools } = await client.listTools();
      const names = tools.map(t => t.name).sort();
      assert.deepEqual(names, [
        'qa_analyze_errors',
        'qa_check_a11y',
        'qa_check_bridge_timeline',
        'qa_compare_runs',
        'qa_measure_perf',
        'qa_record_replay',
        'qa_run_flow',
        'qa_trace_error',
        'qa_validate_contract',
      ]);

      const { resources } = await client.listResources();
      assert.ok(resources.some(r => r.uri === 'qa://workspace/runs'));

      const runsRes = await client.readResource({ uri: 'qa://workspace/runs' });
      const runsPayload = JSON.parse(runsRes.contents[0].text);
      assert.equal(runsPayload.runs.length, 1);
      assert.equal(runsPayload.runs[0].suiteId, 'checkout');
      assert.equal(runsPayload.runs[0].passed, 1);

      const pairRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: {
          filePath: 'cases/checkout.json',
          secondaryFilePath: '.flowqa/runs/20261216-run1/qa-report.json',
        },
      });
      assert.notEqual(pairRes.isError, true);
      const pairJson = parseToolText(pairRes);
      assert.equal(pairJson.valid, true);
      assert.equal(pairJson.pairKind, 'suite+report');

      const traversalRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: { filePath: '../outside.json' },
      });
      assert.equal(traversalRes.isError, true);
      const traversalJson = parseToolText(traversalRes);
      assert.equal(traversalJson.code, 'OUTSIDE_WORKSPACE');

      const missingPeerRes = await client.callTool({
        name: 'qa_analyze_errors',
        arguments: { inlineText: '{"schemaVersion":"browser-error-log/v1","events":[]}' },
      });
      assert.equal(missingPeerRes.isError, true);
      const missingPeerJson = parseToolText(missingPeerRes);
      assert.equal(missingPeerJson.code, 'OPTIONAL_DEPENDENCY_MISSING');
      assert.equal(missingPeerJson.packageName, '@ihyeon/error-to-test');
      assert.equal(missingPeerJson.installCommand, 'npm install @ihyeon/error-to-test');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('In-memory MCP server orchestrates injected peer adapters across analyze, trace, rerun, compare, and replay', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-e2e-adapters-'));
  try {
    await mkdir(path.join(workspace, 'cases'), { recursive: true });
    await mkdir(path.join(workspace, 'analysis-out'), { recursive: true });
    await mkdir(path.join(workspace, '.flowqa', 'runs', 'run-1'), { recursive: true });
    await mkdir(path.join(workspace, '.flowqa', 'runs', 'run-2'), { recursive: true });
    await writeFile(path.join(workspace, 'errors.json'), '{"schemaVersion":"browser-error-log/v1","events":[]}', 'utf8');
    await writeFile(path.join(workspace, 'cases', 'suite.json'), JSON.stringify({ id: 'checkout', cases: [{ id: 'A' }, { id: 'B' }] }), 'utf8');

    const calls = [];
    const loaders = {
      async loadErrorToTest() {
        return {
          analyzeErrors(content, opts) {
            calls.push(['analyzeErrors', content.length > 0, opts]);
            return {
              schemaVersion: 'error-to-test/analysis-1',
              coverage: { total: 1 },
              groups: [{ id: 'group-1', project: 'shop', type: 'error', count: 1, message: 'boom', eventIds: ['evt-1'] }],
              candidates: [{ id: 'TC-1', groupId: 'group-1', title: 'Check boom', state: 'draft', questions: [] }],
              warnings: [],
            };
          },
          async writeBundle(dir) {
            calls.push(['writeBundle', dir]);
          },
          async readEventTrace(dir, eventId, opts) {
            calls.push(['readEventTrace', dir, eventId, opts]);
            return { schemaVersion: 'error-to-test/trace-1', found: true, eventId, matches: [{ groupId: 'group-1' }] };
          },
        };
      },
      async loadFlowQa() {
        return {
          async readSuite(p) {
            return JSON.parse(await (await import('node:fs/promises')).readFile(p, 'utf8'));
          },
          validateSuite(suite) {
            return { ok: true, suite };
          },
          async readConfig() {
            return { targets: { local: { kind: 'web', url: 'http://127.0.0.1:4173' } } };
          },
          async readSavedReport(dir) {
            if (dir.endsWith('run-1')) {
              return { runId: 'run-1', target: { name: 'local' }, cases: [{ id: 'A', status: 'passed' }, { id: 'B', status: 'failed' }] };
            }
            return { runId: 'run-2', target: { name: 'local' }, cases: [{ id: 'B', status: 'passed' }] };
          },
          prepareRerunSelection(previous, _suite, _config) {
            calls.push(['prepareRerunSelection', previous.runId]);
            return { caseIds: ['B'], targetName: 'local', targetFingerprint: 'fp-1', targetMatches: true };
          },
          async runSuite(opts) {
            calls.push(['runSuite', opts.targetName, opts.caseIds, opts.parentRunId]);
            return {
              runDir: path.join(workspace, '.flowqa', 'runs', 'run-2'),
              report: {
                runId: 'run-2',
                suiteId: 'checkout',
                suiteHash: 'hash-1',
                status: 'passed',
                cases: [{ id: 'B', title: 'Case B', status: 'passed' }],
              },
            };
          },
          compareReports(base, cur) {
            calls.push(['compareReports', base.runId, cur.runId]);
            return { summary: { fixed: 1, regressed: 0 }, cases: [{ id: 'B', category: 'fixed' }] };
          },
        };
      },
      async loadDemoVideo() {
        return {
          async replayFlowQa(opts) {
            calls.push(['replayFlowQa', opts.caseId, opts.format, opts.lang, opts.dryRun]);
            return { kind: 'web', format: opts.format, caseId: opts.caseId, dryRun: opts.dryRun, exitCode: 0 };
          },
        };
      },
    };

    const { server } = await createQaMcpServer({ workspace, loaders });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-adapter-client', version: '0.1.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const analyzeRes = parseToolText(await client.callTool({
        name: 'qa_analyze_errors',
        arguments: { inputPath: 'errors.json', outDir: 'bundle-new', top: 5 },
      }));
      assert.equal(analyzeRes.groupCount, 1);
      assert.equal(analyzeRes.outDir, 'bundle-new');
      assert.match(analyzeRes.reviewNotice, /human review/i);

      const traceRes = parseToolText(await client.callTool({
        name: 'qa_trace_error',
        arguments: { analysisDir: 'analysis-out', eventId: 'evt-1', project: 'shop' },
      }));
      assert.equal(traceRes.found, true);

      const rerunRes = parseToolText(await client.callTool({
        name: 'qa_run_flow',
        arguments: { suitePath: 'cases/suite.json', rerunFromRunDir: '.flowqa/runs/run-1' },
      }));
      assert.equal(rerunRes.ok, true);
      assert.equal(rerunRes.parentRunId, 'run-1');
      assert.equal(rerunRes.cases[0].id, 'B');

      const cmpRes = parseToolText(await client.callTool({
        name: 'qa_compare_runs',
        arguments: { baselineRunDir: '.flowqa/runs/run-1', currentRunDir: '.flowqa/runs/run-2' },
      }));
      assert.equal(cmpRes.summary.fixed, 1);

      const replayRes = parseToolText(await client.callTool({
        name: 'qa_record_replay',
        arguments: {
          runDir: '.flowqa/runs/run-2',
          caseId: 'B',
          outPath: 'videos/b.webm',
          format: 'webm',
          lang: 'ko',
          dryRun: true,
        },
      }));
      assert.equal(replayRes.format, 'webm');
      assert.equal(replayRes.outPath, 'videos/b.webm');
      assert.equal(replayRes.dryRun, true);
      assert.ok(calls.some(c => c[0] === 'prepareRerunSelection'));
      assert.ok(calls.some(c => c[0] === 'replayFlowQa' && c[2] === 'webm' && c[3] === 'ko'));
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Real stdio MCP server subprocess handles handshake, tools, and resources over stdio', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-e2e-stdio-'));
  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliBin, '--workspace', workspace],
      cwd: repoRoot,
    });
    const client = new Client({ name: 'qa-mcp-stdio-client', version: '0.1.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 9);

      const res = await client.callTool({
        name: 'qa_validate_contract',
        arguments: {
          json: JSON.stringify({ project: 'demo', eventId: 'evt-99' }),
        },
      });
      assert.notEqual(res.isError, true);
      const parsed = parseToolText(res);
      assert.equal(parsed.valid, true);
      assert.equal(parsed.kind, 'browser-error-log/reference');

      const runs = await client.readResource({ uri: 'qa://workspace/runs' });
      const runsJson = JSON.parse(runs.contents[0].text);
      assert.deepEqual(runsJson.runs, []);
    } finally {
      await client.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
