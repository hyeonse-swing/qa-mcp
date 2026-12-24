import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createQaMcpServer } from '../dist/esm/index.js';
import { publishedPeers, requirePublishedPeer } from './published-peers.mjs';

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
}

function makeStat(median) {
  return { count: 3, median, min: median, max: median, p25: median, p75: median, iqr: 0 };
}

function makePerfReport({
  url = 'http://127.0.0.1:4173/',
  perf = 95,
  lcpMs = 1400,
  totalBytes = 204800,
  fingerprint = 'a'.repeat(64),
} = {}) {
  return {
    schemaVersion: 'perf-median/report-1',
    toolVersion: '0.1.2',
    measuredAt: '2026-12-20T00:00:00Z',
    url,
    path: '/',
    preset: 'mobile',
    runsRequested: 3,
    warmupRuns: 1,
    environment: {
      os: 'darwin',
      arch: 'arm64',
      nodeVersion: 'v22.22.0',
      cpuCount: 8,
      browserVersion: 'Chrome/135.0.0.0',
      browserUserAgent: 'HeadlessChrome/135.0.0.0',
      lighthouseVersion: '13.9.0',
      preset: 'mobile',
      path: '/',
      fingerprint,
    },
    runs: [
      {
        index: 1,
        fetchedAt: '2026-12-20T00:00:01Z',
        scores: { performance: perf, accessibility: 98, bestPractices: 100, seo: 100 },
        vitals: { fcpMs: 850, lcpMs, tbtMs: 35, cls: 0.01, speedIndexMs: 1200 },
        transferBytes: {
          total: totalBytes,
          script: Math.round(totalBytes * 0.4),
          stylesheet: 10240,
          font: 20480,
          image: 40960,
          media: 0,
          document: 10240,
          other: 10240,
        },
      },
    ],
    summary: {
      scores: {
        performance: makeStat(perf),
        accessibility: makeStat(98),
        bestPractices: makeStat(100),
        seo: makeStat(100),
      },
      vitals: {
        fcpMs: makeStat(850),
        lcpMs: makeStat(lcpMs),
        tbtMs: makeStat(35),
        cls: makeStat(0.01),
        speedIndexMs: makeStat(1200),
      },
      transferBytes: {
        total: makeStat(totalBytes),
        script: makeStat(Math.round(totalBytes * 0.4)),
        stylesheet: makeStat(10240),
        font: makeStat(20480),
        image: makeStat(40960),
        media: makeStat(0),
        document: makeStat(10240),
        other: makeStat(10240),
      },
    },
  };
}

function makeTimeline({ entries, evictedCount = 0, totalRecorded } = {}) {
  const list = entries ?? [
    {
      id: 'e-1',
      seq: 1,
      timestamp: '2026-12-20T00:00:00.100Z',
      direction: 'web->native',
      adapter: 'ios-webkit',
      channel: 'auth:getToken',
      payload: { scope: 'profile' },
      durationMs: 12,
      status: 'ok',
    },
    {
      id: 'e-2',
      seq: 2,
      timestamp: '2026-12-20T00:00:00.120Z',
      direction: 'native->web',
      adapter: 'native-reply',
      channel: 'auth:tokenReady',
      payload: { ok: true },
      durationMs: 8,
      status: 'ok',
    },
  ];
  return {
    schemaVersion: 'webview-bridge-mock/timeline-1',
    exportedAt: '2026-12-20T00:00:01.000Z',
    safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
    activeScenario: 'auth-smoke',
    maxTimelineEntries: 100,
    totalRecorded: totalRecorded ?? list.length + evictedCount,
    evictedCount,
    entries: list,
  };
}

test('qa_check_bridge_timeline handles pass, missing channel, bridge errors, latency, evictions, and sandbox traversal', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-bridge-'));
  try {
    await mkdir(path.join(workspace, 'timelines'), { recursive: true });
    await writeFile(
      path.join(workspace, 'timelines', 'ok.json'),
      JSON.stringify(makeTimeline()),
      'utf8',
    );

    const { server } = await createQaMcpServer({ workspace });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-bridge-client', version: '0.2.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Pass via workspace filePath
      const okRes = await client.callTool({
        name: 'qa_check_bridge_timeline',
        arguments: {
          filePath: 'timelines/ok.json',
          expectedChannels: ['auth:getToken', 'auth:tokenReady'],
          maxLatencyMs: 50,
        },
      });
      assert.notEqual(okRes.isError, true);
      const okJson = parseToolText(okRes);
      assert.equal(okJson.passed, true);
      assert.equal(okJson.filePath, 'timelines/ok.json');
      assert.equal(okJson.totalEntries, 2);
      assert.equal(okJson.evictedCount, 0);
      assert.deepEqual(okJson.byAdapter, { 'ios-webkit': 1, 'native-reply': 1 });
      assert.deepEqual(okJson.byChannel, { 'auth:getToken': 1, 'auth:tokenReady': 1 });
      assert.deepEqual(okJson.errors, []);
      assert.deepEqual(okJson.missingChannels, []);
      assert.deepEqual(okJson.violations, []);
      assert.equal(okJson.latency.maxMs, 12);
      assert.equal(okJson.latency.avgMs, 10);

      // 2. Missing expected channel violation
      const missingRes = parseToolText(
        await client.callTool({
          name: 'qa_check_bridge_timeline',
          arguments: {
            filePath: 'timelines/ok.json',
            expectedChannels: ['auth:getToken', 'payment:submit'],
          },
        }),
      );
      assert.equal(missingRes.passed, false);
      assert.deepEqual(missingRes.missingChannels, ['payment:submit']);
      assert.ok(missingRes.violations.some(v => v.code === 'MISSING_CHANNEL' && v.channel === 'payment:submit'));

      // 3. Bridge error violation (default failOnErrors=true) vs allowed (failOnErrors=false)
      const errorTimeline = makeTimeline({
        entries: [
          {
            id: 'err-1',
            seq: 1,
            timestamp: '2026-12-20T00:00:00.100Z',
            direction: 'web->native',
            adapter: 'android-interface',
            channel: 'camera:open',
            payload: {},
            durationMs: 120,
            status: 'error',
            error: 'Permission denied',
          },
        ],
      });
      const errFail = parseToolText(
        await client.callTool({
          name: 'qa_check_bridge_timeline',
          arguments: {
            json: JSON.stringify(errorTimeline),
            maxLatencyMs: 50,
          },
        }),
      );
      assert.equal(errFail.passed, false);
      assert.equal(errFail.errors.length, 1);
      assert.equal(errFail.errors[0].error, '[omitted]');
      assert.doesNotMatch(JSON.stringify(errFail), /Permission denied/);
      assert.ok(errFail.violations.some(v => v.code === 'BRIDGE_ERROR'));
      assert.ok(errFail.violations.some(v => v.code === 'LATENCY_EXCEEDED'));

      const errAllowed = parseToolText(
        await client.callTool({
          name: 'qa_check_bridge_timeline',
          arguments: {
            json: JSON.stringify(errorTimeline),
            failOnErrors: false,
          },
        }),
      );
      assert.equal(errAllowed.passed, true);
      assert.equal(errAllowed.errors.length, 1);
      assert.equal(errAllowed.violations.length, 0);

      // 4. Eviction warning (default failOnEvictions=false) vs failure (failOnEvictions=true)
      const evictedTimeline = makeTimeline({ evictedCount: 4 });
      const evictWarn = parseToolText(
        await client.callTool({
          name: 'qa_check_bridge_timeline',
          arguments: { json: JSON.stringify(evictedTimeline) },
        }),
      );
      assert.equal(evictWarn.passed, true);
      assert.equal(evictWarn.evictedCount, 4);
      assert.ok(evictWarn.warnings.some(w => /evicted/i.test(w)));

      const evictFail = parseToolText(
        await client.callTool({
          name: 'qa_check_bridge_timeline',
          arguments: { json: JSON.stringify(evictedTimeline), failOnEvictions: true },
        }),
      );
      assert.equal(evictFail.passed, false);
      assert.ok(evictFail.violations.some(v => v.code === 'TIMELINE_EVICTED' && v.actual === 4));

      // 5. Path traversal blocked
      const traversalRes = await client.callTool({
        name: 'qa_check_bridge_timeline',
        arguments: { filePath: '../secret-timeline.json' },
      });
      assert.equal(traversalRes.isError, true);
      assert.equal(parseToolText(traversalRes).code, 'OUTSIDE_WORKSPACE');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('qa_measure_perf returns OPTIONAL_DEPENDENCY_MISSING when peer is absent and enforces workspace sandboxing', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-perf-missing-'));
  try {
    await writeFile(path.join(workspace, 'base.json'), JSON.stringify(makePerfReport()), 'utf8');
    await writeFile(path.join(workspace, 'cur.json'), JSON.stringify(makePerfReport()), 'utf8');

    const { server } = await createQaMcpServer({ workspace });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-perf-missing-client', version: '0.2.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const missingRes = await client.callTool({
        name: 'qa_measure_perf',
        arguments: { baselinePath: 'base.json', currentPath: 'cur.json' },
      });
      assert.equal(missingRes.isError, true);
      const missingJson = parseToolText(missingRes);
      assert.equal(missingJson.code, 'OPTIONAL_DEPENDENCY_MISSING');
      assert.equal(missingJson.packageName, '@ihyeon/perf-median');
      assert.equal(missingJson.installCommand, 'npm install @ihyeon/perf-median');

      // Path traversal blocked before optional peer loading
      const traversalRes = await client.callTool({
        name: 'qa_measure_perf',
        arguments: { baselinePath: '../outside.json', currentPath: 'cur.json' },
      });
      assert.equal(traversalRes.isError, true);
      assert.equal(parseToolText(traversalRes).code, 'OUTSIDE_WORKSPACE');

      const outTraversalRes = await client.callTool({
        name: 'qa_measure_perf',
        arguments: { url: 'http://127.0.0.1:4173', outPath: '../escape.json' },
      });
      assert.equal(outTraversalRes.isError, true);
      assert.equal(parseToolText(outTraversalRes).code, 'OUTSIDE_WORKSPACE');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('qa_measure_perf orchestrates injected loadPerfMedian adapter in both measure and compare modes', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-perf-adapter-'));
  try {
    const privateText = ['fixture', 'account', 'measure'].join('-');
    const measuredPath = `/profiles/${privateText}?view=${privateText}`;
    await mkdir(path.join(workspace, 'dist-site'), { recursive: true });
    await writeFile(path.join(workspace, 'dist-site', 'index.html'), '<h1>Hello</h1>', 'utf8');
    await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(makePerfReport({ perf: 96, lcpMs: 1300 })), 'utf8');
    await writeFile(path.join(workspace, 'current.json'), JSON.stringify(makePerfReport({ perf: 91, lcpMs: 1700 })), 'utf8');
    await writeFile(
      path.join(workspace, 'budget.json'),
      JSON.stringify({ schemaVersion: 'perf-median/budget-1', minPerformanceScore: 90, maxLcpMs: 2000 }),
      'utf8',
    );

    const calls = [];
    const loaders = {
      async loadPerfMedian() {
        return {
          async measureUrl(opts) {
            calls.push(['measureUrl', opts]);
            const report = makePerfReport({ url: `http://127.0.0.1:4567${measuredPath}`, perf: 97, lcpMs: 1150 });
            report.path = report.environment.path = measuredPath;
            return report;
          },
          parseReportJson(raw) {
            calls.push(['parseReportJson']);
            return JSON.parse(raw);
          },
          parseBudgetJson(raw) {
            calls.push(['parseBudgetJson']);
            return JSON.parse(raw);
          },
          compareMeasurements(baseline, current, opts) {
            calls.push(['compareMeasurements', Boolean(opts?.budget), Boolean(opts?.failOnEnvMismatch)]);
            return {
              schemaVersion: 'perf-median/comparison-1',
              comparedAt: '2026-12-20T00:01:00Z',
              passed: true,
              failOnEnvMismatch: Boolean(opts?.failOnEnvMismatch),
              environmentMatch: true,
              environmentWarnings: [],
              baseline: { measuredAt: baseline.measuredAt, url: baseline.url, path: baseline.path, preset: baseline.preset, runs: baseline.runs.length, fingerprint: baseline.environment.fingerprint },
              current: { measuredAt: current.measuredAt, url: current.url, path: current.path, preset: current.preset, runs: current.runs.length, fingerprint: current.environment.fingerprint },
              scores: [],
              vitals: [],
              transfer: [],
              budgetViolations: [],
            };
          },
          renderMarkdownReport(comparison) {
            calls.push(['renderMarkdownReport']);
            return `# Comparison PASS=${comparison.passed}\n`;
          },
          renderHtmlReport(comparison) {
            calls.push(['renderHtmlReport']);
            return `<!doctype html><h1>PASS=${comparison.passed}</h1>`;
          },
        };
      },
    };

    const { server } = await createQaMcpServer({ workspace, loaders });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-perf-adapter-client', version: '0.2.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Measure mode with serveDir + outPath
      const measureRes = await client.callTool({
        name: 'qa_measure_perf',
        arguments: {
          serveDir: 'dist-site',
          routePath: '/index.html',
          runs: 3,
          warmup: 1,
          preset: 'desktop',
          outPath: 'reports/measured.json',
        },
      });
      assert.notEqual(measureRes.isError, true);
      const measureJson = parseToolText(measureRes);
      assert.equal(measureJson.mode, 'measure');
      assert.equal(measureJson.serveDir, 'dist-site');
      assert.equal(measureJson.outPath, 'reports/measured.json');
      assert.equal(measureJson.summary.scores.performance.median, 97);
      const savedText = await readFile(path.join(workspace, 'reports', 'measured.json'), 'utf8');
      assert.ok(!savedText.includes(privateText));
      const savedMeasured = JSON.parse(savedText);
      assert.equal(savedMeasured.schemaVersion, 'perf-median/report-1');
      assert.equal(savedMeasured.environment.path, '/profiles/[redacted]');
      assert.equal(savedMeasured.url, 'http://127.0.0.1:4567/profiles/[redacted]');
      assert.equal(savedMeasured.runs[0].vitals.lcpMs, 1150);

      // 2. Compare mode writing .md and .html
      const cmpMd = parseToolText(
        await client.callTool({
          name: 'qa_measure_perf',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            budgetPath: 'budget.json',
            failOnEnvMismatch: true,
            outPath: 'reports/diff.md',
          },
        }),
      );
      assert.equal(cmpMd.mode, 'compare');
      assert.equal(cmpMd.passed, true);
      assert.equal(cmpMd.outPath, 'reports/diff.md');
      assert.match(await readFile(path.join(workspace, 'reports', 'diff.md'), 'utf8'), /Comparison PASS=true/);

      const cmpHtml = parseToolText(
        await client.callTool({
          name: 'qa_measure_perf',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            outPath: 'reports/diff.html',
          },
        }),
      );
      assert.equal(cmpHtml.outPath, 'reports/diff.html');
      assert.match(await readFile(path.join(workspace, 'reports', 'diff.html'), 'utf8'), /<!doctype html>/);
      assert.ok(calls.some(c => c[0] === 'measureUrl'));
      assert.ok(calls.some(c => c[0] === 'compareMeasurements' && c[1] === true && c[2] === true));
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test(
  'Published peer @ihyeon/perf-median compares reports, enforces a budget, and renders Markdown and HTML',
  publishedPeers,
  async () => {
    const peerRoot = await requirePublishedPeer('@ihyeon/perf-median');
    const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-real-perf-median-'));
    try {
      const privateText = ['fixture', 'customer', 'report'].join('-');
      const current = makePerfReport({ perf: 82, lcpMs: 2600, totalBytes: 358400, fingerprint: 'b'.repeat(64) });
      current.path = current.environment.path = `/users/${privateText}?lookup=${privateText}`;
      current.url = `http://127.0.0.1:4173${current.path}`;
      await writeFile(
        path.join(workspace, 'baseline.json'),
        JSON.stringify(makePerfReport({ perf: 95, lcpMs: 1400, totalBytes: 204800 }), null, 2),
        'utf8',
      );
      await writeFile(
        path.join(workspace, 'current.json'),
        JSON.stringify(current, null, 2),
        'utf8',
      );
      await writeFile(
        path.join(workspace, 'budget.json'),
        JSON.stringify({
          schemaVersion: 'perf-median/budget-1',
          minPerformanceScore: 90,
          maxLcpMs: 2000,
          maxPerformanceDrop: 5,
        }),
        'utf8',
      );

      const { server } = await createQaMcpServer({
        workspace,
        searchDirs: [peerRoot],
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'qa-mcp-real-perf-client', version: '0.2.0' });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const res = await client.callTool({
          name: 'qa_measure_perf',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            budgetPath: 'budget.json',
            failOnEnvMismatch: true,
            outPath: 'out/perf-diff.md',
          },
        });
        assert.notEqual(res.isError, true);
        const cmp = parseToolText(res);
        assert.equal(cmp.mode, 'compare');
        assert.equal(cmp.schemaVersion, 'perf-median/comparison-1');
        assert.equal(cmp.passed, false);
        assert.equal(cmp.environmentMatch, false);
        assert.deepEqual(cmp.environmentWarnings, ['Path mismatch: baseline="/" vs current="/users/[redacted]".']);
        assert.ok(!JSON.stringify(cmp).includes(privateText));
        assert.ok(cmp.budgetViolations.length >= 3);
        assert.ok(cmp.budgetViolations.some(v => v.metric === 'performance' && v.kind === 'absolute'));
        assert.ok(cmp.budgetViolations.some(v => v.metric === 'performance' && v.kind === 'delta'));
        assert.ok(cmp.budgetViolations.some(v => v.metric === 'lcpMs' && v.kind === 'absolute'));
        assert.equal(cmp.outPath, 'out/perf-diff.md');

        const mdContent = await readFile(path.join(workspace, 'out', 'perf-diff.md'), 'utf8');
        assert.match(mdContent, /@ihyeon\/perf-median Comparison — FAIL/);
        assert.match(mdContent, /Budget Violations/);
        assert.match(mdContent, /Environment Warnings/);
        assert.ok(!mdContent.includes(privateText));

        // Also render HTML with real @ihyeon/perf-median
        const htmlRes = await client.callTool({
          name: 'qa_measure_perf',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            budgetPath: 'budget.json',
            outPath: 'out/perf-diff.html',
          },
        });
        assert.notEqual(htmlRes.isError, true);
        const htmlContent = await readFile(path.join(workspace, 'out', 'perf-diff.html'), 'utf8');
        assert.match(htmlContent, /@ihyeon\/perf-median Comparison Report/);
        assert.match(htmlContent, /Budget Violations/);
        assert.match(htmlContent, /Environment Warnings/);
        assert.ok(!htmlContent.includes(privateText));

        const jsonRes = await client.callTool({
          name: 'qa_measure_perf',
          arguments: { baselinePath: 'baseline.json', currentPath: 'current.json', budgetPath: 'budget.json', outPath: 'out/perf-diff.json' },
        });
        assert.notEqual(jsonRes.isError, true);
        const savedText = await readFile(path.join(workspace, 'out', 'perf-diff.json'), 'utf8');
        assert.ok(!savedText.includes(privateText));
        const saved = JSON.parse(savedText);
        assert.equal(saved.schemaVersion, 'perf-median/comparison-1');
        assert.equal(saved.current.path, '/users/[redacted]');
        assert.equal(saved.current.fingerprint, current.environment.fingerprint);
        assert.equal(saved.vitals.find(metric => metric.metric === 'lcpMs').current.median, 2600);
        assert.ok((await readFile(path.join(workspace, 'current.json'), 'utf8')).includes(privateText));

        await writeFile(path.join(workspace, 'malformed.json'), privateText, 'utf8');
        const malformed = await client.callTool({
          name: 'qa_measure_perf', arguments: { baselinePath: 'baseline.json', currentPath: 'malformed.json' },
        });
        assert.equal(malformed.isError, true);
        assert.match(parseToolText(malformed).error, /^Invalid perf-median report JSON/);
        assert.ok(!JSON.stringify(malformed).includes(privateText));
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
);
