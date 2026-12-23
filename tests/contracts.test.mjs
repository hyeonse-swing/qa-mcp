import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectContractKind,
  validateContractJson,
  validateContractPairJson,
} from '../dist/esm/index.js';

const validErrorExport = {
  schemaVersion: 1,
  exportedAt: '2026-12-16T00:00:00Z',
  events: [
    {
      eventId: 'evt-101',
      project: 'shop-web',
      type: 'javascript',
      message: 'Checkout button failed',
      occurredAt: '2026-12-16T00:00:00Z',
    },
  ],
};

const validReference = {
  project: 'shop-web',
  eventId: 'evt-101',
};

const validProfile = {
  schemaVersion: 'error-to-test/profile-1',
  project: 'shop-web',
  scenarios: [
    {
      id: 'checkout-failure',
      match: { pagePath: '/checkout' },
      expected: 'Show retry banner',
      steps: [{ type: 'open', path: '/checkout' }],
    },
  ],
};

const validSuite = {
  schemaVersion: 'flow-qa/suite-1',
  platform: 'web',
  id: 'checkout-smoke',
  title: 'Checkout smoke',
  requirements: [{ id: 'R1', text: 'Checkout renders cleanly' }],
  cases: [
    {
      id: 'C1',
      title: 'Open checkout',
      requirementIds: ['R1'],
      steps: [{ type: 'open', path: '/checkout' }],
    },
  ],
};

const validReport = {
  schemaVersion: 'flow-qa/report-1',
  runId: '11111111-1111-4111-8111-111111111111',
  suiteId: 'checkout-smoke',
  suiteHash: 'a'.repeat(64),
  status: 'passed',
  cases: [{ id: 'C1', status: 'passed' }],
};

const validJourneyReport = {
  schemaVersion: 'flow-qa/journey-report-1',
  journeyId: 'j-1',
  steps: [{ name: 'web', status: 'passed' }],
};

function makeStat(median) {
  return { count: 3, median, min: median, max: median, p25: median, p75: median, iqr: 0 };
}

const validPerfReport = {
  schemaVersion: 'perf-median/report-1',
  toolVersion: '0.1.2',
  measuredAt: '2026-12-20T00:00:00Z',
  url: 'http://127.0.0.1:4173/',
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
    fingerprint: 'e'.repeat(64),
  },
  runs: [
    {
      index: 1,
      fetchedAt: '2026-12-20T00:00:01Z',
      scores: { performance: 94, accessibility: 98, bestPractices: 100, seo: 100 },
      vitals: { fcpMs: 900, lcpMs: 1450, tbtMs: 45, cls: 0.01, speedIndexMs: 1300 },
      transferBytes: { total: 204800, script: 81920, stylesheet: 10240, font: 20480, image: 61440, media: 0, document: 10240, other: 20480 },
    },
    {
      index: 2,
      fetchedAt: '2026-12-20T00:00:02Z',
      scores: { performance: 95, accessibility: 98, bestPractices: 100, seo: 100 },
      vitals: { fcpMs: 880, lcpMs: 1400, tbtMs: 40, cls: 0.01, speedIndexMs: 1280 },
      transferBytes: { total: 204800, script: 81920, stylesheet: 10240, font: 20480, image: 61440, media: 0, document: 10240, other: 20480 },
    },
    {
      index: 3,
      fetchedAt: '2026-12-20T00:00:03Z',
      scores: { performance: 96, accessibility: 98, bestPractices: 100, seo: 100 },
      vitals: { fcpMs: 870, lcpMs: 1380, tbtMs: 35, cls: 0.01, speedIndexMs: 1250 },
      transferBytes: { total: 204800, script: 81920, stylesheet: 10240, font: 20480, image: 61440, media: 0, document: 10240, other: 20480 },
    },
  ],
  summary: {
    scores: {
      performance: makeStat(95),
      accessibility: makeStat(98),
      bestPractices: makeStat(100),
      seo: makeStat(100),
    },
    vitals: {
      fcpMs: makeStat(880),
      lcpMs: makeStat(1400),
      tbtMs: makeStat(40),
      cls: makeStat(0.01),
      speedIndexMs: makeStat(1280),
    },
    transferBytes: {
      total: makeStat(204800),
      script: makeStat(81920),
      stylesheet: makeStat(10240),
      font: makeStat(20480),
      image: makeStat(61440),
      media: makeStat(0),
      document: makeStat(10240),
      other: makeStat(20480),
    },
  },
};

const validPerfBudget = {
  schemaVersion: 'perf-median/budget-1',
  minPerformanceScore: 90,
  minAccessibilityScore: 95,
  maxLcpMs: 2000,
  maxCls: 0.1,
  maxTotalTransferKB: 250,
  maxScriptTransferKB: 100,
};

const validBridgeTimeline = {
  schemaVersion: 'webview-bridge-mock/timeline-1',
  exportedAt: '2026-12-20T00:00:00Z',
  safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
  activeScenario: 'checkout-happy-path',
  maxTimelineEntries: 500,
  totalRecorded: 2,
  evictedCount: 0,
  entries: [
    {
      id: 'entry-1',
      seq: 1,
      timestamp: '2026-12-20T00:00:00.100Z',
      direction: 'web->native',
      adapter: 'ios-webkit',
      channel: 'checkout:pay',
      payload: { amount: 12000 },
      durationMs: 18,
      status: 'ok',
    },
    {
      id: 'entry-2',
      seq: 2,
      timestamp: '2026-12-20T00:00:00.130Z',
      direction: 'native->web',
      adapter: 'native-reply',
      channel: 'checkout:pay:result',
      payload: { ok: true },
      durationMs: 5,
      status: 'ok',
    },
  ],
};

const validA11yReport = {
  schemaVersion: 'a11y-gate/report-1',
  generatedAt: '2026-12-21T00:00:00Z',
  toolVersion: '0.1.0',
  origin: 'http://127.0.0.1:4173',
  routes: ['/'],
  themes: ['light'],
  viewports: [{ name: 'desktop', width: 1280, height: 800 }],
  tags: ['wcag2a', 'wcag2aa'],
  axeVersion: '4.14.1',
  targets: [
    {
      route: '/',
      url: 'http://127.0.0.1:4173/',
      theme: 'light',
      viewport: 'desktop',
      width: 1280,
      height: 800,
      violationCount: 1,
      passesCount: 12,
      incompleteCount: 0,
      durationMs: 42,
    },
  ],
  summary: {
    totalTargets: 1,
    totalViolations: 1,
    byImpact: { critical: 0, serious: 1, moderate: 0, minor: 0, unknown: 0 },
    byTheme: { light: 1, dark: 0 },
  },
  violations: [
    {
      fingerprint: '1111222233334444',
      route: '/',
      theme: 'light',
      viewport: 'desktop',
      ruleId: 'color-contrast',
      impact: 'serious',
      description: 'Insufficient contrast',
      help: 'Elements must have sufficient color contrast',
      helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/color-contrast',
      tags: ['wcag2aa'],
      target: ['#cta'],
      htmlSnippet: '<button id="cta">Buy</button>',
      failureSummary: 'Fix color contrast',
    },
  ],
};

const validA11yBaseline = {
  schemaVersion: 'a11y-gate/baseline-1',
  generatedAt: '2026-12-21T00:00:00Z',
  entries: [
    {
      fingerprint: '1111222233334444',
      route: '/',
      theme: 'light',
      viewport: 'desktop',
      ruleId: 'color-contrast',
      impact: 'serious',
      target: ['#cta'],
    },
  ],
};

test('validates all 11 supported @ihyeon JSON contract types', () => {
  const fixtures = [
    ['browser-error-log/v1', validErrorExport],
    ['browser-error-log/reference', validReference],
    ['error-to-test/profile-1', validProfile],
    ['flow-qa/suite-1', validSuite],
    ['flow-qa/report-1', validReport],
    ['flow-qa/journey-report-1', validJourneyReport],
    ['perf-median/report-1', validPerfReport],
    ['perf-median/budget-1', validPerfBudget],
    ['webview-bridge-mock/timeline-1', validBridgeTimeline],
    ['a11y-gate/report-1', validA11yReport],
    ['a11y-gate/baseline-1', validA11yBaseline],
  ];

  for (const [expectedKind, payload] of fixtures) {
    assert.equal(detectContractKind(payload), expectedKind);
    const result = validateContractJson(JSON.stringify(payload));
    assert.equal(result.valid, true, `Expected ${expectedKind} to pass: ${JSON.stringify(result.errors)}`);
    assert.equal(result.kind, expectedKind);
    assert.equal(result.errors.length, 0);
  }
});

test('handles UTF-8 BOM, malformed JSON, and sensitive key warnings', () => {
  const bomResult = validateContractJson(`\uFEFF${JSON.stringify(validReference)}`);
  assert.equal(bomResult.valid, true);
  assert.equal(bomResult.kind, 'browser-error-log/reference');

  const malformed = validateContractJson('{broken');
  assert.equal(malformed.valid, false);
  assert.equal(malformed.kind, 'unknown');
  assert.equal(malformed.errors.length, 1);

  const sensitive = validateContractJson(JSON.stringify({
    ...validErrorExport,
    events: [{ ...validErrorExport.events[0], headers: { authorization: 'Bearer abc' } }],
  }));
  assert.equal(sensitive.valid, true);
  assert.ok(sensitive.warnings.some(w => w.path.includes('authorization')));
});

test('validates cross-contract pairs and flags mismatches', () => {
  const okSuiteReport = validateContractPairJson(JSON.stringify(validSuite), JSON.stringify(validReport));
  assert.equal(okSuiteReport.valid, true);
  assert.equal(okSuiteReport.pairKind, 'suite+report');

  const badSuiteReport = validateContractPairJson(
    JSON.stringify(validSuite),
    JSON.stringify({ ...validReport, suiteId: 'different-suite', cases: [{ id: 'UNKNOWN', status: 'failed' }] }),
  );
  assert.equal(badSuiteReport.valid, false);
  assert.ok(badSuiteReport.crossErrors.length >= 2);

  const okRefPair = validateContractPairJson(JSON.stringify(validErrorExport), JSON.stringify(validReference));
  assert.equal(okRefPair.valid, true);
  assert.equal(okRefPair.pairKind, 'errors+reference');

  const wrongProjectRef = validateContractPairJson(
    JSON.stringify(validErrorExport),
    JSON.stringify({ project: 'other-app', eventId: 'evt-101' }),
  );
  assert.equal(wrongProjectRef.valid, false);
  assert.ok(wrongProjectRef.crossErrors.some(i => i.severity === 'error'));

  const okProfilePair = validateContractPairJson(JSON.stringify(validErrorExport), JSON.stringify(validProfile));
  assert.equal(okProfilePair.valid, true);
  assert.equal(okProfilePair.pairKind, 'errors+profile');

  // perf-report+budget pair in both orders (pass)
  const okPerfPair1 = validateContractPairJson(JSON.stringify(validPerfReport), JSON.stringify(validPerfBudget));
  assert.equal(okPerfPair1.valid, true);
  assert.equal(okPerfPair1.pairKind, 'perf-report+budget');
  assert.equal(okPerfPair1.crossErrors.length, 0);

  const okPerfPair2 = validateContractPairJson(JSON.stringify(validPerfBudget), JSON.stringify(validPerfReport));
  assert.equal(okPerfPair2.valid, true);
  assert.equal(okPerfPair2.pairKind, 'perf-report+budget');
  assert.equal(okPerfPair2.crossErrors.length, 0);

  // perf-report+budget pair violation + delta threshold warning
  const strictBudget = {
    schemaVersion: 'perf-median/budget-1',
    minPerformanceScore: 99,
    maxLcpMs: 1000,
    maxTotalTransferKB: 150,
    maxLcpDeltaMs: 100,
  };
  const badPerfPair = validateContractPairJson(JSON.stringify(validPerfReport), JSON.stringify(strictBudget));
  assert.equal(badPerfPair.valid, false);
  assert.equal(badPerfPair.pairKind, 'perf-report+budget');
  assert.equal(badPerfPair.crossErrors.length, 3);
  assert.ok(badPerfPair.crossErrors.some(e => e.path === '$.minPerformanceScore'));
  assert.ok(badPerfPair.crossErrors.some(e => e.path === '$.maxLcpMs'));
  assert.ok(badPerfPair.crossErrors.some(e => e.path === '$.maxTotalTransferKB'));
  assert.ok(badPerfPair.crossWarnings.some(w => /maxLcpDeltaMs/.test(w.message)));
});

test('rejects unknown budget keys alone and with a report in either order', () => {
  const report = JSON.stringify(validPerfReport);
  for (const fields of [{}, { maxLcpMs: 2000 }]) {
    const budget = JSON.stringify({ schemaVersion: 'perf-median/budget-1', ...fields, maxLCPMs: 1 });
    const result = validateContractJson(budget);
    assert.equal(result.valid, false);
    assert.equal(result.metadata.thresholdCount, Object.keys(fields).length);
    assert.equal(result.errors[0].path, '$.maxLCPMs');
    assert.match(result.errors[0].message, /maxLCPMs.*maxLcpMs/);
    for (const [first, second] of [[budget, report], [report, budget]]) {
      const pair = validateContractPairJson(first, second);
      assert.equal(pair.pairKind, 'perf-report+budget');
      assert.equal(pair.valid, false);
      assert.match(pair.summary, /failed/);
    }
  }
  const empty = validateContractJson(JSON.stringify({ schemaVersion: 'perf-median/budget-1' }));
  assert.equal(empty.valid, true);
  assert.ok(empty.warnings.some(w => /no threshold rules/.test(w.message)));
});

test('flags invalid perf-median and webview-bridge-mock contract fields', () => {
  const badPerfReport = validateContractJson(JSON.stringify({
    schemaVersion: 'perf-median/report-1',
    url: '',
    preset: 'tablet',
    runs: [],
  }));
  assert.equal(badPerfReport.valid, false);
  assert.equal(badPerfReport.kind, 'perf-median/report-1');
  assert.ok(badPerfReport.errors.length >= 4);

  const badPerfBudget = validateContractJson(JSON.stringify({
    schemaVersion: 'perf-median/budget-1',
    minPerformanceScore: 120,
    maxLcpMs: -5,
    unknownRule: 42,
  }));
  assert.equal(badPerfBudget.valid, false);
  assert.equal(badPerfBudget.kind, 'perf-median/budget-1');
  assert.equal(badPerfBudget.errors.length, 3);
  assert.ok(badPerfBudget.errors.some(e => e.path === '$.unknownRule' && e.severity === 'error'));

  const badTimeline = validateContractJson(JSON.stringify({
    schemaVersion: 'webview-bridge-mock/timeline-1',
    exportedAt: '',
    safeArea: { top: -1, right: 0, bottom: 0, left: 0 },
    evictedCount: 2,
    entries: [
      { id: '', seq: -1, timestamp: '', direction: 'sideways', adapter: 'unknown', channel: '', status: 'pending' },
    ],
  }));
  assert.equal(badTimeline.valid, false);
  assert.equal(badTimeline.kind, 'webview-bridge-mock/timeline-1');
  assert.ok(badTimeline.errors.length >= 7);
  assert.ok(badTimeline.warnings.some(w => w.path === '$.evictedCount'));
});

test('missing budgeted medians fail in either order and zero paint is not a measurement', () => {
  const report = structuredClone(validPerfReport);
  report.summary.scores.accessibility = null;
  delete report.summary.transferBytes.script;
  for (const pair of [[report, validPerfBudget], [validPerfBudget, report]]) {
    const result = validateContractPairJson(...pair.map(item => JSON.stringify(item)));
    assert.equal(result.valid, false);
    assert.deepEqual(result.crossErrors.map(issue => issue.path), ['$.minAccessibilityScore', '$.maxScriptTransferKB']);
    assert.ok(result.crossErrors.every(issue => issue.message.includes('not measured')));
  }
  for (const key of ['fcpMs', 'lcpMs']) {
    const bad = structuredClone(validPerfReport);
    bad.summary.vitals[key].median = 0;
    bad.runs[0].vitals[key] = 0;
    const result = validateContractPairJson(JSON.stringify(bad), JSON.stringify(validPerfBudget));
    assert.equal(result.valid, false);
    assert.equal(result.primary.errors.filter(issue => issue.path.includes(key)).length, 2);
  }
});
