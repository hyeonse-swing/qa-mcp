import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createQaMcpServer,
  detectContractKind,
  handleCheckA11y,
  PACKAGE_VERSION,
  validateContractJson,
  validateContractPairJson,
} from '../dist/esm/index.js';
import { publishedPeers, requirePublishedPeer } from './published-peers.mjs';

function parseToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length > 0);
  const first = result.content[0];
  assert.equal(first.type, 'text');
  return JSON.parse(first.text);
}

function makeViolation({
  fingerprint = 'aaaa1111bbbb2222',
  route = '/',
  theme = 'light',
  viewport = 'desktop',
  ruleId = 'color-contrast',
  impact = 'serious',
  target = ['#cta'],
} = {}) {
  return {
    fingerprint,
    width: 1280, height: 800,
    route,
    theme,
    viewport,
    ruleId,
    impact,
    description: `Violation for ${ruleId}`,
    help: `Fix ${ruleId}`,
    helpUrl: `https://dequeuniversity.com/rules/axe/4.10/${ruleId}`,
    tags: ['wcag2a', 'wcag2aa'],
    target,
    htmlSnippet: `<button id="${target[0]?.replace(/^#/, '') || 'btn'}">Click</button>`,
    failureSummary: `Failure summary for ${ruleId}`,
  };
}

function makeA11yReport({
  origin = 'http://127.0.0.1:4173',
  violations = [makeViolation()],
} = {}) {
  const byImpact = { critical: 0, serious: 0, moderate: 0, minor: 0, unknown: 0 };
  const byTheme = { light: 0, dark: 0 };
  for (const v of violations) {
    byImpact[v.impact] = (byImpact[v.impact] ?? 0) + 1;
    byTheme[v.theme] = (byTheme[v.theme] ?? 0) + 1;
  }
  return {
    schemaVersion: 'a11y-gate/report-1',
    generatedAt: '2026-12-21T00:00:00Z',
    toolVersion: '0.1.0',
    origin,
    routes: ['/'],
    themes: ['light', 'dark'],
    viewports: [{ name: 'desktop', width: 1280, height: 800 }],
    tags: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
    axeVersion: '4.14.1',
    targets: [
      {
        route: '/',
        url: `${origin}/`,
        theme: 'light',
        viewport: 'desktop',
        width: 1280,
        height: 800,
        evaluatedRules: ['button-name', 'color-contrast'],
        violationCount: violations.length,
        passesCount: 15,
        incompleteCount: 0,
        durationMs: 55,
      },
    ],
    summary: {
      totalTargets: 1,
      totalViolations: violations.length,
      byImpact,
      byTheme,
    },
    violations,
  };
}

function makeA11yBaseline({ entries, waivers } = {}) {
  return {
    schemaVersion: 'a11y-gate/baseline-1',
    generatedAt: '2026-12-20T00:00:00Z',
    entries: entries ?? [
      {
        fingerprint: 'aaaa1111bbbb2222',
        route: '/',
        theme: 'light',
        viewport: 'desktop',
        ruleId: 'color-contrast',
        impact: 'serious',
        target: ['#cta'],
      },
    ],
    ...(waivers ? { waivers } : {}),
  };
}

test('validates a11y-gate/report-1, a11y-gate/baseline-1, and a11y-report+baseline pair in either order', () => {
  const persisted = makeViolation({ fingerprint: 'fp-persisted-001', ruleId: 'color-contrast' });
  const waived = makeViolation({ fingerprint: 'fp-waived-002', ruleId: 'image-alt', target: ['#hero-img'] });
  const added = makeViolation({ fingerprint: 'fp-new-003', ruleId: 'label', impact: 'critical', target: ['#email'] });

  const cleanReport = makeA11yReport({ violations: [persisted, waived] });
  const baselineWithActiveWaiver = makeA11yBaseline({
    entries: [
      {
        fingerprint: 'fp-persisted-001',
        route: '/',
        theme: 'light',
        viewport: 'desktop',
        ruleId: 'color-contrast',
        impact: 'serious',
        target: ['#cta'],
      },
      {
        fingerprint: 'fp-resolved-999',
        width: 1280, height: 800,
        route: '/',
        theme: 'light',
        viewport: 'desktop',
        ruleId: 'button-name',
        impact: 'critical',
        target: ['#old-btn'],
      },
    ],
    waivers: [
      {
        id: 'W-ACTIVE',
        fingerprint: 'fp-waived-002',
        reason: 'Marketing banner alt text scheduled for next release',
        expiresAt: '2099-12-31',
      },
    ],
  });

  // 1. Standalone report-1 validation
  assert.equal(detectContractKind(cleanReport), 'a11y-gate/report-1');
  const reportRes = validateContractJson(JSON.stringify(cleanReport));
  assert.equal(reportRes.valid, true);
  assert.equal(reportRes.kind, 'a11y-gate/report-1');
  assert.equal(reportRes.metadata.targetCount, 1);
  assert.equal(reportRes.metadata.totalViolations, 2);
  assert.equal(reportRes.errors.length, 0);

  // Invalid report-1
  const badReportRes = validateContractJson(JSON.stringify({
    schemaVersion: 'a11y-gate/report-1',
    generatedAt: '',
    origin: '',
    targets: 'not-an-array',
    violations: [{ fingerprint: '', route: '/', theme: 'sepia', viewport: '', ruleId: '', impact: 'fatal', target: 'bad' }],
    summary: { totalViolations: -1 },
  }));
  assert.equal(badReportRes.valid, false);
  assert.equal(badReportRes.kind, 'a11y-gate/report-1');
  assert.ok(badReportRes.errors.length >= 6);

  // 2. Standalone baseline-1 validation (active vs expired waiver warning vs invalid)
  assert.equal(detectContractKind(baselineWithActiveWaiver), 'a11y-gate/baseline-1');
  const activeBaseRes = validateContractJson(JSON.stringify(baselineWithActiveWaiver));
  assert.equal(activeBaseRes.valid, true);
  assert.equal(activeBaseRes.kind, 'a11y-gate/baseline-1');
  assert.equal(activeBaseRes.metadata.entryCount, 2);
  assert.equal(activeBaseRes.metadata.waiverCount, 1);
  assert.equal(activeBaseRes.metadata.expiredWaiverCount, 0);
  assert.equal(activeBaseRes.warnings.length, 0);

  const baselineWithExpiredWaiver = makeA11yBaseline({
    entries: baselineWithActiveWaiver.entries,
    waivers: [
      {
        id: 'W-EXPIRED',
        ruleId: 'image-alt',
        reason: 'Old temporary waiver',
        expiresAt: '2020-01-01',
      },
    ],
  });
  const expiredBaseRes = validateContractJson(JSON.stringify(baselineWithExpiredWaiver));
  assert.equal(expiredBaseRes.valid, true);
  assert.equal(expiredBaseRes.metadata.expiredWaiverCount, 1);
  assert.ok(expiredBaseRes.warnings.some(w => w.path === '$.waivers[0].expiresAt' && /expired/i.test(w.message)));

  const badBaseRes = validateContractJson(JSON.stringify({
    schemaVersion: 'a11y-gate/baseline-1',
    generatedAt: '',
    entries: [{ fingerprint: '', route: '', theme: 'neon', viewport: '', ruleId: '', impact: 'mega', target: 123 }],
    waivers: [{ reason: '', expiresAt: 'not-a-date' }],
  }));
  assert.equal(badBaseRes.valid, false);
  assert.ok(badBaseRes.errors.some(e => e.path === '$.waivers[0].reason'));
  assert.ok(badBaseRes.errors.some(e => e.path === '$.waivers[0].expiresAt'));
  assert.ok(badBaseRes.errors.some(e => /at least one matcher/i.test(e.message)));

  // 3. Cross-contract pair a11y-report+baseline in BOTH orders (clean pass)
  const pairForward = validateContractPairJson(
    JSON.stringify(cleanReport),
    JSON.stringify(baselineWithActiveWaiver),
  );
  assert.equal(pairForward.valid, true);
  assert.equal(pairForward.pairKind, 'a11y-report+baseline');
  assert.equal(pairForward.crossErrors.length, 0);
  assert.match(pairForward.summary, /0 new, 1 persisted, 1 resolved, 1 waived/);

  const pairReverse = validateContractPairJson(
    JSON.stringify(baselineWithActiveWaiver),
    JSON.stringify(cleanReport),
  );
  assert.equal(pairReverse.valid, true);
  assert.equal(pairReverse.pairKind, 'a11y-report+baseline');
  assert.equal(pairReverse.crossErrors.length, 0);
  assert.match(pairReverse.summary, /0 new, 1 persisted, 1 resolved, 1 waived/);

  // 4. Cross-contract pair flags BOTH new violations AND expired waivers
  const regressedReport = makeA11yReport({ violations: [persisted, added] });
  const pairFail = validateContractPairJson(
    JSON.stringify(regressedReport),
    JSON.stringify(baselineWithExpiredWaiver),
  );
  assert.equal(pairFail.valid, false);
  assert.equal(pairFail.pairKind, 'a11y-report+baseline');
  assert.ok(pairFail.crossErrors.some(e => e.path === '$.violations[fp-new-003]' && /New accessibility violation/.test(e.message)));
  assert.ok(pairFail.crossErrors.some(e => e.path === '$.waivers[0].expiresAt' && /expired/i.test(e.message)));
  assert.match(pairFail.summary, /1 new, 1 persisted, 1 resolved, 1 expired waiver/);
});

test('a11y-report+baseline marks absent findings as resolved only for explicitly scanned target tuples', () => {
  const known = makeViolation({ fingerprint: 'fp-known' });
  const resolved = makeViolation({ fingerprint: 'fp-resolved', ruleId: 'button-name' });
  const omittedCombination = makeViolation({ fingerprint: 'fp-omitted-combination', theme: 'dark', viewport: 'mobile' });
  const omittedRoute = makeViolation({ fingerprint: 'fp-omitted-route', route: '/?mode=compact' });
  const report = makeA11yReport({ violations: [known] });
  const [target] = report.targets;
  report.routes.push(omittedRoute.route);
  report.viewports.push({ name: 'mobile', width: 390, height: 844 });
  report.targets.push({ ...target, theme: 'dark' }, { ...target, viewport: 'mobile' });
  report.summary.totalTargets = report.targets.length;
  const baseline = makeA11yBaseline({ entries: [known, resolved, omittedCombination, omittedRoute] });

  for (const pair of [[report, baseline], [baseline, report]]) {
    const result = validateContractPairJson(...pair.map(value => JSON.stringify(value)));
    assert.equal(result.valid, true);
    assert.match(result.summary, /0 new, 1 persisted, 1 resolved, 2 unscanned/);
    assert.ok(result.crossWarnings.some(w => w.path === '$.targets' && /2 baseline violation/.test(w.message)));
  }

  for (const targets of [[], undefined]) {
    const result = validateContractPairJson(JSON.stringify({ ...report, targets }), JSON.stringify(baseline));
    assert.equal(result.valid, targets !== undefined);
    assert.match(result.summary, /0 new, 1 persisted, 0 resolved, 3 unscanned/);
  }
});

test('qa_check_a11y returns OPTIONAL_DEPENDENCY_MISSING when peer is absent and enforces workspace sandboxing first', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-a11y-missing-'));
  try {
    await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(makeA11yBaseline()), 'utf8');
    await writeFile(path.join(workspace, 'current.json'), JSON.stringify(makeA11yReport()), 'utf8');

    const { server } = await createQaMcpServer({ workspace });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-a11y-missing-client', version: PACKAGE_VERSION });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // Missing optional peer error in compare mode
      const missingCompare = await client.callTool({
        name: 'qa_check_a11y',
        arguments: { baselinePath: 'baseline.json', currentPath: 'current.json' },
      });
      assert.equal(missingCompare.isError, true);
      const missingCompareJson = parseToolText(missingCompare);
      assert.equal(missingCompareJson.code, 'OPTIONAL_DEPENDENCY_MISSING');
      assert.equal(missingCompareJson.packageName, '@ihyeon/a11y-gate');
      assert.equal(missingCompareJson.installCommand, 'npm install @ihyeon/a11y-gate');

      // Missing optional peer error in scan mode
      const missingScan = await client.callTool({
        name: 'qa_check_a11y',
        arguments: { url: 'http://127.0.0.1:4173' },
      });
      assert.equal(missingScan.isError, true);
      const missingScanJson = parseToolText(missingScan);
      assert.equal(missingScanJson.code, 'OPTIONAL_DEPENDENCY_MISSING');
      assert.equal(missingScanJson.packageName, '@ihyeon/a11y-gate');

      // Sandbox traversal checks fail BEFORE lazy-loading @ihyeon/a11y-gate
      const baseTraversal = await client.callTool({
        name: 'qa_check_a11y',
        arguments: { baselinePath: '../outside.json', currentPath: 'current.json' },
      });
      assert.equal(baseTraversal.isError, true);
      assert.equal(parseToolText(baseTraversal).code, 'OUTSIDE_WORKSPACE');

      const serveTraversal = await client.callTool({
        name: 'qa_check_a11y',
        arguments: { serveDir: '../outside-site' },
      });
      assert.equal(serveTraversal.isError, true);
      assert.equal(parseToolText(serveTraversal).code, 'OUTSIDE_WORKSPACE');

      const outTraversal = await client.callTool({
        name: 'qa_check_a11y',
        arguments: { url: 'http://127.0.0.1:4173', outPath: '../escape.md' },
      });
      assert.equal(outTraversal.isError, true);
      assert.equal(parseToolText(outTraversal).code, 'OUTSIDE_WORKSPACE');
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('qa_check_a11y orchestrates injected loadA11yGate adapter in both scan and compare modes and exports CJS parity', async () => {
  // Confirm ESM & CJS export parity for handleCheckA11y
  assert.equal(typeof handleCheckA11y, 'function');
  const req = createRequire(import.meta.url);
  const cjsMod = req('../dist/cjs/cjs.js');
  assert.equal(typeof cjsMod.handleCheckA11y, 'function');
  assert.equal(cjsMod.PACKAGE_VERSION, PACKAGE_VERSION);

  const workspace = await mkdtemp(path.join(tmpdir(), 'qa-mcp-a11y-adapter-'));
  try {
    await mkdir(path.join(workspace, 'site'), { recursive: true });
    await writeFile(path.join(workspace, 'site', 'index.html'), '<html lang="en"><body><h1>OK</h1></body></html>', 'utf8');
    const baseline = makeA11yBaseline();
    baseline.entries[0].theme = 'dark';
    await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(baseline), 'utf8');
    await writeFile(path.join(workspace, 'current.json'), JSON.stringify(makeA11yReport()), 'utf8');

    const calls = [];
    const loaders = {
      async loadA11yGate() {
        return {
          parseViewportSpecs(raw) {
            calls.push(['parseViewportSpecs', raw]);
            return raw.map(name => ({ name, width: name === 'mobile' ? 390 : 1280, height: name === 'mobile' ? 844 : 800 }));
          },
          async auditUrl(opts) {
            calls.push(['auditUrl', opts]);
            return makeA11yReport({ origin: opts.url ?? 'http://127.0.0.1:4173', violations: [] });
          },
          parseBaselineJson(raw) {
            calls.push(['parseBaselineJson']);
            return JSON.parse(raw);
          },
          parseReportJson(raw) {
            calls.push(['parseReportJson']);
            return JSON.parse(raw);
          },
          compareReports(baseline, current, opts) {
            calls.push(['compareReports', Boolean(baseline), opts?.failOn, opts?.failOnExpiredWaivers]);
            return {
              schemaVersion: 'a11y-gate/comparison-1',
              comparedAt: '2026-12-21T00:01:00Z',
              passed: true,
              failOn: opts?.failOn ?? 'minor',
              failOnExpiredWaivers: opts?.failOnExpiredWaivers ?? true,
              hasBaseline: baseline !== null,
              origin: current.origin,
              routes: current.routes,
              themes: current.themes,
              viewports: current.viewports.map(v => v.name),
              tags: current.tags,
              summary: {
                totalCurrent: current.violations.length,
                newCount: 0,
                resolvedCount: 0,
                unscannedCount: 1,
                persistedCount: current.violations.length,
                waivedCount: 0,
                expiredWaiverCount: 0,
                failingNewCount: 0,
              },
              newViolations: [],
              resolvedViolations: [],
              unscannedViolations: baseline.entries,
              persistedViolations: current.violations,
              waivedViolations: [],
              expiredWaivers: [],
            };
          },
          renderMarkdownReport(comparison) {
            calls.push(['renderMarkdownReport']);
            return `# A11y PASS=${comparison.passed}\n`;
          },
          renderHtmlReport(comparison) {
            calls.push(['renderHtmlReport']);
            return `<!doctype html><h1>A11y PASS=${comparison.passed}</h1>`;
          },
        };
      },
    };

    const { server } = await createQaMcpServer({ workspace, loaders });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'qa-mcp-a11y-adapter-client', version: PACKAGE_VERSION });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      // 1. Scan mode with serveDir + baselinePath + outPath (.json)
      const scanRes = await client.callTool({
        name: 'qa_check_a11y',
        arguments: {
          serveDir: 'site',
          routes: ['/'],
          themes: ['light'],
          viewports: ['desktop', 'mobile'],
          tags: ['wcag2a', 'wcag2aa'],
          baselinePath: 'baseline.json',
          failOn: 'serious',
          outPath: 'out/scan-report.json',
        },
      });
      assert.notEqual(scanRes.isError, true);
      const scanJson = parseToolText(scanRes);
      assert.equal(scanJson.mode, 'scan');
      assert.equal(scanJson.schemaVersion, 'a11y-gate/report-1');
      assert.equal(scanJson.passed, true);
      assert.equal(scanJson.serveDir, 'site');
      assert.equal(scanJson.baselinePath, 'baseline.json');
      assert.equal(scanJson.outPath, 'out/scan-report.json');
      assert.equal(scanJson.comparison.schemaVersion, 'a11y-gate/comparison-1');
      assert.equal(scanJson.comparison.summary.unscannedCount, 1);
      assert.deepEqual(scanJson.comparison.unscannedViolations, baseline.entries.map(entry => ({ ...entry, target: [] })));
      const savedScan = JSON.parse(await readFile(path.join(workspace, 'out', 'scan-report.json'), 'utf8'));
      assert.equal(savedScan.schemaVersion, 'a11y-gate/report-1');

      // 2. Compare mode writing .json, .md, and .html
      const cmpJsonRes = parseToolText(
        await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            failOn: 'moderate',
            failOnExpiredWaivers: false,
            outPath: 'out/cmp.json',
          },
        }),
      );
      assert.equal(cmpJsonRes.mode, 'compare');
      assert.equal(cmpJsonRes.passed, true);
      assert.equal(cmpJsonRes.outPath, 'out/cmp.json');
      assert.equal(cmpJsonRes.summary.unscannedCount, 1);
      assert.deepEqual(cmpJsonRes.unscannedViolations, baseline.entries.map(entry => ({ ...entry, target: [] })));
      const savedCmp = JSON.parse(await readFile(path.join(workspace, 'out', 'cmp.json'), 'utf8'));
      assert.equal(savedCmp.schemaVersion, 'a11y-gate/comparison-1');

      const cmpMdRes = parseToolText(
        await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            outPath: 'out/cmp.md',
          },
        }),
      );
      assert.equal(cmpMdRes.outPath, 'out/cmp.md');
      assert.match(await readFile(path.join(workspace, 'out', 'cmp.md'), 'utf8'), /A11y PASS=true/);

      const cmpHtmlRes = parseToolText(
        await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            outPath: 'out/cmp.html',
          },
        }),
      );
      assert.equal(cmpHtmlRes.outPath, 'out/cmp.html');
      assert.match(await readFile(path.join(workspace, 'out', 'cmp.html'), 'utf8'), /<!doctype html>/);

      assert.ok(calls.some(c => c[0] === 'parseViewportSpecs'));
      assert.ok(calls.some(c => c[0] === 'auditUrl'));
      assert.ok(calls.some(c => c[0] === 'compareReports' && c[1] === true && c[2] === 'moderate' && c[3] === false));
    } finally {
      await client.close();
      await server.close();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test(
  'Published peer @ihyeon/a11y-gate compares reports, renders Markdown and HTML, and scans a site',
  publishedPeers,
  async () => {
    const peerRoot = await requirePublishedPeer('@ihyeon/a11y-gate');
    const base = await mkdtemp(path.join(tmpdir(), 'qa-mcp-real-a11y-gate-'));
    const workspace = path.join(base, 'workspace');

    try {
      await mkdir(path.join(workspace, 'site'), { recursive: true });
      const privateText = ['fixture', 'customer', 'screen'].join('-');
      const structuralTarget = ':root > :nth-child(2)';
      const persisted = makeViolation({ fingerprint: 'persisted-fp-0001', ruleId: 'color-contrast', impact: 'serious' });
      const regressed = makeViolation({ fingerprint: 'new-fp-0000000002', ruleId: 'image-alt', impact: 'critical', target: [structuralTarget, `[data-account="${privateText}"]`] });
      regressed.htmlSnippet = `<button>${privateText}</button>`;
      regressed.failureSummary = privateText;
      const currentReport = makeA11yReport({ violations: [persisted, regressed] });
      const baseline = makeA11yBaseline({
        entries: [
          {
            fingerprint: 'persisted-fp-0001',
            route: '/',
            theme: 'light',
            viewport: 'desktop',
            ruleId: 'color-contrast',
            impact: 'serious',
            target: ['#cta'],
          },
          {
            fingerprint: 'resolved-fp-00003',
            width: 1280, height: 800,
            route: '/',
            theme: 'light',
            viewport: 'desktop',
            ruleId: 'button-name',
            impact: 'serious',
            target: [structuralTarget, `[data-account="${privateText}"]`],
            reason: privateText,
          },
        ],
        waivers: [
          {
            id: 'W-OLD',
            ruleId: 'label',
            selector: `[data-account="${privateText}"]`,
            reason: privateText,
            expiresAt: '2020-01-01',
          },
        ],
      });

      await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(baseline, null, 2), 'utf8');
      await writeFile(path.join(workspace, 'current.json'), JSON.stringify(currentReport, null, 2), 'utf8');
      await writeFile(
        path.join(workspace, 'site', 'index.html'),
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Accessible Smoke</title></head><body><main><h1>Hello A11y</h1><p>Clean accessible static page.</p></main></body></html>',
        'utf8',
      );

      const { server } = await createQaMcpServer({
        workspace,
        searchDirs: [peerRoot],
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'qa-mcp-real-a11y-client', version: PACKAGE_VERSION });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        // 1. Real compare mode with Markdown output
        const cmpMdRes = await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            failOn: 'serious',
            failOnExpiredWaivers: true,
            outPath: 'out/a11y-diff.md',
          },
        });
        assert.notEqual(cmpMdRes.isError, true);
        const cmp = parseToolText(cmpMdRes);
        assert.equal(cmp.mode, 'compare');
        assert.equal(cmp.schemaVersion, 'a11y-gate/comparison-1');
        assert.equal(cmp.passed, false);
        assert.equal(cmp.summary.newCount, 1);
        assert.equal(cmp.summary.persistedCount, 1);
        assert.equal(cmp.summary.resolvedCount, 1);
        assert.equal(cmp.summary.expiredWaiverCount, 1);
        assert.equal(cmp.summary.failingNewCount, 1);
        assert.equal(cmp.outPath, 'out/a11y-diff.md');
        assert.deepEqual(cmp.newViolations[0].target, [structuralTarget]);
        assert.ok(!JSON.stringify(cmp).includes(privateText));

        const mdContent = await readFile(path.join(workspace, 'out', 'a11y-diff.md'), 'utf8');
        assert.match(mdContent, /@ihyeon\/a11y-gate Regression Report — FAIL/);
        assert.match(mdContent, /Expired Waivers/);
        assert.ok(!mdContent.includes(privateText));
        assert.match(mdContent, /W-OLD|resolved-fp-00003/);

        // 2. Real compare mode with HTML output
        const cmpHtmlRes = await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            baselinePath: 'baseline.json',
            currentPath: 'current.json',
            outPath: 'out/a11y-diff.html',
          },
        });
        assert.notEqual(cmpHtmlRes.isError, true);
        const htmlContent = await readFile(path.join(workspace, 'out', 'a11y-diff.html'), 'utf8');
        assert.match(htmlContent, /@ihyeon\/a11y-gate Regression Report/);
        assert.match(htmlContent, /Expired Waivers/);
        assert.ok(!htmlContent.includes(privateText));

        const cmpJsonRes = await client.callTool({
          name: 'qa_check_a11y',
          arguments: { baselinePath: 'baseline.json', currentPath: 'current.json', outPath: 'out/a11y-diff.json' },
        });
        assert.notEqual(cmpJsonRes.isError, true);
        const savedText = await readFile(path.join(workspace, 'out', 'a11y-diff.json'), 'utf8');
        assert.ok(!savedText.includes(privateText));
        const saved = JSON.parse(savedText);
        assert.equal(saved.schemaVersion, 'a11y-gate/comparison-1');
        assert.deepEqual(saved.newViolations[0].target, [structuralTarget, '[element]']);
        assert.equal(saved.resolvedViolations[0].fingerprint, 'resolved-fp-00003');
        assert.equal(saved.resolvedViolations[0].width, 1280);
        assert.equal(saved.expiredWaivers[0].waiver.id, 'W-OLD');
        assert.equal(saved.expiredWaivers[0].waiver.expiresAt, '2020-01-01');
        assert.ok((await readFile(path.join(workspace, 'baseline.json'), 'utf8')).includes(privateText));

        // 3. Real Playwright + axe-core scan mode against sandboxed static serveDir
        const scanRes = await client.callTool({
          name: 'qa_check_a11y',
          arguments: {
            serveDir: 'site',
            routes: ['/'],
            themes: ['light'],
            viewports: ['desktop'],
            outPath: 'out/live-scan.json',
          },
        });
        assert.notEqual(scanRes.isError, true);
        const scan = parseToolText(scanRes);
        assert.equal(scan.mode, 'scan');
        assert.equal(scan.schemaVersion, 'a11y-gate/report-1');
        assert.equal(scan.passed, true);
        assert.equal(scan.summary.totalTargets, 1);
        assert.equal(scan.summary.totalViolations, 0);
        assert.equal(scan.outPath, 'out/live-scan.json');

        // 4. Validate the real generated report with qa_validate_contract
        const valRes = await client.callTool({
          name: 'qa_validate_contract',
          arguments: { filePath: 'out/live-scan.json' },
        });
        assert.notEqual(valRes.isError, true);
        const val = parseToolText(valRes);
        assert.equal(val.valid, true);
        assert.equal(val.kind, 'a11y-gate/report-1');
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  },
);

test('a resolved accessibility finding requires both rule and viewport size evidence', () => {
  const report = makeA11yReport({ violations: [] });
  const [target] = report.targets;
  const entry = makeViolation({ ruleId: 'button-name' });
  for (const [sample, previous] of [
    [{ ...target, evaluatedRules: ['color-contrast'] }, entry],
    [{ ...target, evaluatedRules: undefined }, entry],
    [{ ...target, width: 1024 }, entry],
    [target, { ...entry, height: undefined }],
  ]) {
    const result = validateContractPairJson(
      JSON.stringify({ ...report, targets: [sample] }),
      JSON.stringify(makeA11yBaseline({ entries: [previous] })),
    );
    assert.equal(result.valid, true);
    assert.match(result.summary, /0 resolved, 1 unscanned/);
  }
});
