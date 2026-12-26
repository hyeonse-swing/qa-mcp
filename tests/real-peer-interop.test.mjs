import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createQaMcpServer,
  inspectOptionalTools,
  PACKAGE_VERSION,
  resolveOptionalPackagePath,
} from '../dist/esm/index.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(repoRoot, 'bin', 'qa-mcp.mjs');

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
}

/**
 * Install realistic local fixture packages under `<baseDir>/node_modules/@ihyeon/...`
 * mirroring real strict `exports` maps (without exporting `./package.json`).
 */
async function installRealisticPeerFixtures(baseDir) {
  const protocolDir = path.join(baseDir, 'node_modules', '@ihyeon', 'browser-error-log-protocol');
  const ettDir = path.join(baseDir, 'node_modules', '@ihyeon', 'error-to-test');
  await mkdir(path.join(protocolDir, 'dist'), { recursive: true });
  await mkdir(path.join(ettDir, 'dist', 'cjs'), { recursive: true });

  await writeFile(
    path.join(protocolDir, 'package.json'),
    JSON.stringify(
      {
        name: '@ihyeon/browser-error-log-protocol',
        version: '0.2.99',
        type: 'module',
        main: './dist/index.cjs',
        exports: {
          '.': {
            import: './dist/index.js',
            require: './dist/index.cjs',
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );
  await writeFile(
    path.join(protocolDir, 'dist', 'index.cjs'),
    `exports.PROTOCOL_VERSION = 1;\nexports.isBrowserErrorExport = (v) => Boolean(v && v.schemaVersion === 1 && Array.isArray(v.events));\n`,
    'utf8',
  );
  await writeFile(
    path.join(protocolDir, 'dist', 'index.js'),
    `export const PROTOCOL_VERSION = 1;\nexport const isBrowserErrorExport = (v) => Boolean(v && v.schemaVersion === 1 && Array.isArray(v.events));\n`,
    'utf8',
  );

  await writeFile(
    path.join(ettDir, 'package.json'),
    JSON.stringify(
      {
        name: '@ihyeon/error-to-test',
        version: '0.5.99',
        type: 'module',
        main: './dist/cjs/index.cjs',
        exports: {
          '.': {
            import: './dist/index.js',
            require: './dist/cjs/index.cjs',
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  const ettImplCjs = `'use strict';
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

function analyzeErrors(content, options = {}) {
  const parsed = JSON.parse(String(content).replace(/^\\uFEFF/, ''));
  const events = Array.isArray(parsed.events) ? parsed.events : [];
  const grouped = new Map();
  for (const ev of events) {
    const key = [ev.project || 'default', ev.type || 'javascript', ev.message || ''].join('|');
    if (!grouped.has(key)) {
      grouped.set(key, {
        id: 'group-' + String(grouped.size + 1).padStart(16, '0'),
        project: ev.project || 'default',
        environment: ev.environment || 'prod',
        release: ev.release || '1.0.0',
        type: ev.type || 'javascript',
        message: ev.message || 'Unknown error',
        count: 0,
        eventIds: [],
      });
    }
    const g = grouped.get(key);
    g.count += 1;
    const eid = typeof ev.eventId === 'string' ? ev.eventId : typeof ev.id === 'string' ? ev.id : null;
    if (eid) g.eventIds.push(eid);
  }
  const minCount = typeof options.minCount === 'number' ? options.minCount : 1;
  const top = typeof options.top === 'number' ? options.top : 100;
  const groups = [...grouped.values()];
  const eligible = groups.filter(g => g.count >= minCount).slice(0, top);
  const candidates = eligible.map((g, i) => ({
    id: 'TC-' + (i + 1),
    groupId: g.id,
    title: 'Prevent ' + g.type + ': ' + g.message,
    state: 'draft',
    questions: ['Confirm expected behavior after fix?'],
  }));
  return {
    schemaVersion: 'error-to-test/analysis-1',
    coverage: { kind: 'browser-error-json', inputCount: events.length, duplicates: 0, filtered: 0, partial: false },
    groups,
    candidates,
    warnings: [],
  };
}

async function writeBundle(directory, analysis) {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'analysis.json'), JSON.stringify(analysis, null, 2), 'utf8');
  await writeFile(path.join(directory, 'candidates.json'), JSON.stringify(analysis.candidates ?? [], null, 2), 'utf8');
  return ['analysis.json', 'candidates.json'];
}

async function readEventTrace(directory, eventId, options = {}) {
  const analysis = JSON.parse(await readFile(path.join(directory, 'analysis.json'), 'utf8'));
  const groups = Array.isArray(analysis.groups) ? analysis.groups : [];
  const candidates = Array.isArray(analysis.candidates) ? analysis.candidates : [];
  const matches = groups
    .filter(g => Array.isArray(g.eventIds) && g.eventIds.includes(eventId))
    .filter(g => !options.project || g.project === options.project)
    .map(g => ({
      groupId: g.id,
      project: g.project,
      environment: g.environment,
      release: g.release,
      suppliedRecords: g.count,
      status: 'draft-only',
      reasons: ['human-review-pending'],
      nextAction: 'Review candidate before running Flow QA.',
      cases: candidates
        .filter(c => c.groupId === g.id)
        .map(c => ({ caseId: c.id, candidateId: c.id, state: c.state, blockers: [], status: 'not-run' })),
    }));
  return {
    schemaVersion: 'error-to-test/trace-1',
    eventId,
    ...(options.project ? { project: options.project } : {}),
    found: matches.length > 0,
    runCount: 0,
    availableTargets: [],
    matches,
    warnings: [],
  };
}

exports.analyzeErrors = analyzeErrors;
exports.writeBundle = writeBundle;
exports.readEventTrace = readEventTrace;
`;
  await writeFile(path.join(ettDir, 'dist', 'cjs', 'index.cjs'), ettImplCjs, 'utf8');
  await writeFile(
    path.join(ettDir, 'dist', 'index.js'),
    `import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nconst mod = req('./cjs/index.cjs');\nexport const analyzeErrors = mod.analyzeErrors;\nexport const writeBundle = mod.writeBundle;\nexport const readEventTrace = mod.readEventTrace;\n`,
    'utf8',
  );
}

const SAMPLE_BEL_EXPORT = {
  schemaVersion: 1,
  project: 'checkout-web',
  exportedAt: '2026-12-18T00:00:00Z',
  events: [
    {
      eventId: 'evt-checkout-500',
      project: 'checkout-web',
      environment: 'prod',
      release: '2.4.0',
      type: 'http',
      message: 'POST /api/checkout returned 500',
      timestamp: '2026-12-18T00:00:00Z',
      page: '/checkout',
    },
    {
      eventId: 'evt-checkout-501',
      project: 'checkout-web',
      environment: 'prod',
      release: '2.4.0',
      type: 'http',
      message: 'POST /api/checkout returned 500',
      timestamp: '2026-12-18T00:01:00Z',
      page: '/checkout',
    },
  ],
};

test('Dynamic peer resolver reads exact versions from strict exports packages without ./package.json export', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-peer-ver-'));
  try {
    await installRealisticPeerFixtures(base);

    const ettResolved = resolveOptionalPackagePath('@ihyeon/error-to-test', base);
    assert.ok(ettResolved);
    assert.equal(ettResolved.version, '0.5.99');

    const protoResolved = resolveOptionalPackagePath('@ihyeon/browser-error-log-protocol', base);
    assert.ok(protoResolved);
    assert.equal(protoResolved.version, '0.2.99');

    const inspected = inspectOptionalTools(base);
    assert.equal(inspected.find(p => p.packageName === '@ihyeon/error-to-test')?.version, '0.5.99');
    assert.equal(inspected.find(p => p.packageName === '@ihyeon/browser-error-log-protocol')?.version, '0.2.99');

    const { stdout } = await execFileAsync(process.execPath, [cliBin, 'doctor', '--workspace', base, '--json'], {
      cwd: repoRoot,
    });
    const doctor = JSON.parse(stdout);
    assert.equal(doctor.workspaceValid, true);
    const ettDoc = doctor.optionalPackages.find(p => p.packageName === '@ihyeon/error-to-test');
    const protoDoc = doctor.optionalPackages.find(p => p.packageName === '@ihyeon/browser-error-log-protocol');
    assert.equal(ettDoc.installed, true);
    assert.equal(ettDoc.version, '0.5.99');
    assert.equal(protoDoc.installed, true);
    assert.equal(protoDoc.version, '0.2.99');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('Live stdio MCP server dynamically resolves workspace peer without mocked loaders across analyze -> trace -> validate chain', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-real-peer-stdio-'));
  try {
    await installRealisticPeerFixtures(workspace);
    await writeFile(path.join(workspace, 'errors.json'), JSON.stringify(SAMPLE_BEL_EXPORT, null, 2), 'utf8');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliBin, '--workspace', workspace],
      cwd: repoRoot,
    });
    const client = new Client({ name: 'qa-mcp-real-peer-client', version: PACKAGE_VERSION });
    await client.connect(transport);

    try {
      // 1. Validate Browser Error Log v1 export
      const validateExport = parseToolText(
        await client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: 'errors.json' },
        }),
      );
      assert.equal(validateExport.valid, true);
      assert.equal(validateExport.kind, 'browser-error-log/v1');

      // 2. Analyze errors via real dynamic Node createRequire/import() resolution (NO mocked loaders)
      const analyzeRes = await client.callTool({
        name: 'qa_analyze_errors',
        arguments: {
          inputPath: 'errors.json',
          outDir: 'analysis-bundle',
          top: 5,
        },
      });
      assert.notEqual(analyzeRes.isError, true);
      const analyze = parseToolText(analyzeRes);
      assert.equal(analyze.schemaVersion, 'error-to-test/analysis-1');
      assert.equal(analyze.outDir, 'analysis-bundle');
      assert.equal(analyze.groupCount, 1);
      assert.equal(analyze.candidateCount, 1);
      assert.equal(analyze.groups[0].count, 2);
      assert.deepEqual(analyze.groups[0].sampleEventIds, []);
      assert.equal(analyze.groups[0].message, '[omitted]');
      assert.match(analyze.reviewNotice, /human review/i);

      // 3. Trace eventId from the on-disk bundle written in step 2
      const traceRes = await client.callTool({
        name: 'qa_trace_error',
        arguments: {
          analysisDir: 'analysis-bundle',
          eventId: 'evt-checkout-500',
          project: 'checkout-web',
        },
      });
      assert.notEqual(traceRes.isError, true);
      const trace = parseToolText(traceRes);
      assert.equal(trace.schemaVersion, 'error-to-test/trace-1');
      assert.equal(trace.found, true);
      assert.equal(trace.analysisDir, 'analysis-bundle');
      assert.equal(trace.matches.length, 1);
      assert.equal(trace.matches[0].project, 'checkout-web');
      assert.equal(trace.matches[0].cases[0].candidateId, 'TC-1');

      // 4. Cross-contract validate the original errors.json against the traced event reference
      const pairRes = await client.callTool({
        name: 'qa_validate_contract',
        arguments: {
          filePath: 'errors.json',
          secondaryJson: JSON.stringify({
            project: trace.matches[0].project,
            eventId: trace.eventId,
          }),
        },
      });
      assert.notEqual(pairRes.isError, true);
      const pair = parseToolText(pairRes);
      assert.equal(pair.valid, true);
      assert.equal(pair.pairKind, 'errors+reference');
    } finally {
      await client.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('createQaMcpServer resolves optional peer from external searchDirs without mocked loaders', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-searchdirs-'));
  const workspace = path.join(base, 'workspace');
  const peerRoot = path.join(base, 'shared-peers');
  await mkdir(workspace, { recursive: true });
  await mkdir(peerRoot, { recursive: true });

  try {
    await installRealisticPeerFixtures(peerRoot);
    await writeFile(path.join(workspace, 'errors.json'), JSON.stringify(SAMPLE_BEL_EXPORT, null, 2), 'utf8');

    const { server } = await createQaMcpServer({
      workspace,
      searchDirs: [peerRoot],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-searchdirs-client', version: PACKAGE_VERSION });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const analyze = parseToolText(
        await client.callTool({
          name: 'qa_analyze_errors',
          arguments: { inputPath: 'errors.json', outDir: 'out' },
        }),
      );
      assert.equal(analyze.groupCount, 1);
      assert.equal(analyze.outDir, 'out');

      const trace = parseToolText(
        await client.callTool({
          name: 'qa_trace_error',
          arguments: { analysisDir: 'out', eventId: 'evt-checkout-501', project: 'checkout-web' },
        }),
      );
      assert.equal(trace.found, true);
      assert.equal(trace.matches[0].suppliedRecords, 2);

      const pair = parseToolText(
        await client.callTool({
          name: 'qa_validate_contract',
          arguments: {
            filePath: 'errors.json',
            secondaryJson: JSON.stringify({ project: trace.matches[0].project, eventId: trace.eventId }),
          },
        }),
      );
      assert.equal(pair.valid, true);
      assert.equal(pair.pairKind, 'errors+reference');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
