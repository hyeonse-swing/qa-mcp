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

test('validates all 6 supported @ihyeon JSON contract types', () => {
  const fixtures = [
    ['browser-error-log/v1', validErrorExport],
    ['browser-error-log/reference', validReference],
    ['error-to-test/profile-1', validProfile],
    ['flow-qa/suite-1', validSuite],
    ['flow-qa/report-1', validReport],
    ['flow-qa/journey-report-1', validJourneyReport],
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
});
