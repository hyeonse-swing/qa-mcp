import { malformedJsonMessage } from './privacy.js';

export type ContractKind =
  | 'browser-error-log/v1'
  | 'browser-error-log/reference'
  | 'error-to-test/profile-1'
  | 'flow-qa/suite-1'
  | 'flow-qa/report-1'
  | 'flow-qa/journey-report-1'
  | 'perf-median/report-1'
  | 'perf-median/budget-1'
  | 'webview-bridge-mock/timeline-1'
  | 'a11y-gate/report-1'
  | 'a11y-gate/baseline-1'
  | 'unknown';

export interface ContractIssue {
  severity: 'error' | 'warning';
  path: string;
  message: string;
}

export interface ContractValidationResult {
  valid: boolean;
  kind: ContractKind;
  summary: string;
  metadata: Record<string, string | number | boolean>;
  errors: ContractIssue[];
  warnings: ContractIssue[];
  nextStep?: string;
}

export interface PairValidationResult {
  valid: boolean;
  pairKind:
    | 'suite+report'
    | 'errors+reference'
    | 'errors+profile'
    | 'perf-report+budget'
    | 'a11y-report+baseline'
    | 'unsupported';
  primary: ContractValidationResult;
  secondary: ContractValidationResult;
  crossErrors: ContractIssue[];
  crossWarnings: ContractIssue[];
  summary: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const BEL_EVENT_TYPES = new Set(['javascript', 'promise', 'react', 'network', 'http', 'console', 'resource', 'manual', 'custom']);
const SENSITIVE_KEY_RE = /^(?:password|token|authorization|cookie|secret|apiKey|creditCard|ssn)$/i;
const PERF_PRESETS = new Set(['mobile', 'desktop']);
const PERF_BUDGET_ABSOLUTE_KEYS = new Set([
  'minPerformanceScore',
  'minAccessibilityScore',
  'minBestPracticesScore',
  'maxFcpMs',
  'maxLcpMs',
  'maxTbtMs',
  'maxCls',
  'maxSpeedIndexMs',
  'maxTotalTransferKB',
  'maxScriptTransferKB',
  'maxStylesheetTransferKB',
  'maxFontTransferKB',
  'maxImageTransferKB',
  'maxMediaTransferKB',
]);
const PERF_BUDGET_DELTA_KEYS = new Set([
  'maxPerformanceDrop',
  'maxFcpDeltaMs',
  'maxLcpDeltaMs',
  'maxTbtDeltaMs',
  'maxClsDelta',
  'maxTotalTransferDeltaKB',
  'maxScriptTransferDeltaKB',
  'maxImageTransferDeltaKB',
]);
const PERF_BUDGET_KEY_BY_LOWERCASE = new Map(
  [...PERF_BUDGET_ABSOLUTE_KEYS, ...PERF_BUDGET_DELTA_KEYS].map(key => [key.toLowerCase(), key]),
);
const PERF_BUDGET_SCORE_KEYS = new Set([
  'minPerformanceScore',
  'minAccessibilityScore',
  'minBestPracticesScore',
]);
const BRIDGE_DIRECTIONS = new Set(['web->native', 'native->web']);
const BRIDGE_ADAPTERS = new Set(['ios-webkit', 'android-interface', 'rn-webview', 'native-reply']);
const BRIDGE_STATUSES = new Set(['ok', 'error']);
const A11Y_THEMES = new Set(['light', 'dark']);
const A11Y_IMPACTS = new Set(['minor', 'moderate', 'serious', 'critical', 'unknown']);
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoExpirationMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = ISO_DATE_ONLY_RE.test(trimmed) ? `${trimmed}T23:59:59.999Z` : trimmed;
  const parsed = Date.parse(candidate);
  return Number.isNaN(parsed) ? null : parsed;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function matchesA11yWaiver(
  violation: Record<string, unknown>,
  waiver: Record<string, unknown>,
): boolean {
  if (nonEmptyString(waiver.fingerprint) && violation.fingerprint !== waiver.fingerprint.trim()) {
    return false;
  }
  if (nonEmptyString(waiver.ruleId) && violation.ruleId !== waiver.ruleId.trim()) {
    return false;
  }
  if (nonEmptyString(waiver.route) && violation.route !== waiver.route.trim()) {
    return false;
  }
  if (nonEmptyString(waiver.selector)) {
    const needle = waiver.selector.trim();
    const target = isStringArray(violation.target) ? violation.target : [];
    const joined = target.join(' >> ');
    const matched = target.some(sel => sel === needle || sel.includes(needle)) || joined.includes(needle);
    if (!matched) return false;
  }
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function getMetricMedian(container: unknown, key: string): number | null {
  if (!isRecord(container)) return null;
  const stat = container[key];
  if (!isRecord(stat)) return null;
  return isFiniteNumber(stat.median) ? stat.median : null;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function a11yScanTargetKey(record: Record<string, unknown>): string | null {
  const { route, theme, viewport } = record;
  if (!nonEmptyString(route) || typeof theme !== 'string' || !A11Y_THEMES.has(theme) || !nonEmptyString(viewport)) {
    return null;
  }
  const { width, height } = record;
  if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0 ||
      typeof height !== 'number' || !Number.isInteger(height) || height <= 0) return null;
  return JSON.stringify([route, theme, viewport, width, height]);
}

function parseJsonInput(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'Input JSON is empty.' };
  }
  if (Buffer.byteLength(raw, 'utf8') > 10 * 1024 * 1024) {
    return { ok: false, error: 'Input JSON exceeds the 10 MiB limit.' };
  }
  try {
    return { ok: true, value: JSON.parse(raw.replace(/^\uFEFF/, '')) };
  } catch (err) {
    return { ok: false, error: malformedJsonMessage(err) };
  }
}

export function detectContractKind(value: unknown): ContractKind {
  if (!isRecord(value)) return 'unknown';
  const sv = value.schemaVersion;
  if (sv === 1 && Array.isArray(value.events)) return 'browser-error-log/v1';
  if (sv === 'error-to-test/profile-1') return 'error-to-test/profile-1';
  if (sv === 'flow-qa/suite-1') return 'flow-qa/suite-1';
  if (sv === 'flow-qa/report-1') return 'flow-qa/report-1';
  if (sv === 'flow-qa/journey-report-1') return 'flow-qa/journey-report-1';
  if (sv === 'perf-median/report-1') return 'perf-median/report-1';
  if (sv === 'perf-median/budget-1') return 'perf-median/budget-1';
  if (sv === 'webview-bridge-mock/timeline-1') return 'webview-bridge-mock/timeline-1';
  if (sv === 'a11y-gate/report-1') return 'a11y-gate/report-1';
  if (sv === 'a11y-gate/baseline-1') return 'a11y-gate/baseline-1';
  if (sv === undefined && typeof value.project === 'string' && typeof value.eventId === 'string' && Object.keys(value).length <= 3) {
    return 'browser-error-log/reference';
  }
  return 'unknown';
}

function scanSensitiveKeys(value: unknown, basePath: string, warnings: ContractIssue[], depth = 0): void {
  if (depth > 4 || !isRecord(value)) return;
  for (const [k, v] of Object.entries(value)) {
    const p = `${basePath}.${k}`;
    if (SENSITIVE_KEY_RE.test(k)) {
      warnings.push({ severity: 'warning', path: p, message: `Potentially sensitive field "${k}" detected.` });
    } else if (isRecord(v)) {
      scanSensitiveKeys(v, p, warnings, depth + 1);
    }
  }
}

export function validateContractJson(rawJson: string): ContractValidationResult {
  const parsed = parseJsonInput(rawJson);
  if (!parsed.ok) {
    return {
      valid: false,
      kind: 'unknown',
      summary: parsed.error,
      metadata: {},
      errors: [{ severity: 'error', path: '$', message: parsed.error }],
      warnings: [],
    };
  }
  return validateContractValue(parsed.value);
}

export function validateContractValue(value: unknown): ContractValidationResult {
  const errors: ContractIssue[] = [];
  const warnings: ContractIssue[] = [];
  const kind = detectContractKind(value);

  if (!isRecord(value) || kind === 'unknown') {
    errors.push({
      severity: 'error',
      path: '$.schemaVersion',
      message:
        'Unrecognized @ihyeon contract. Expected schemaVersion 1 (events), error-to-test/profile-1, flow-qa/suite-1, flow-qa/report-1, flow-qa/journey-report-1, perf-median/report-1, perf-median/budget-1, webview-bridge-mock/timeline-1, a11y-gate/report-1, a11y-gate/baseline-1, or { project, eventId } reference.',
    });
    return { valid: false, kind: 'unknown', summary: 'Unknown contract format.', metadata: {}, errors, warnings };
  }

  if (kind === 'browser-error-log/reference') {
    if (!nonEmptyString(value.project)) errors.push({ severity: 'error', path: '$.project', message: 'project must be a non-empty string.' });
    if (!nonEmptyString(value.eventId)) errors.push({ severity: 'error', path: '$.eventId', message: 'eventId must be a non-empty string.' });
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid event reference (${value.project} / ${value.eventId}).` : 'Invalid event reference.',
      metadata: {
        project: typeof value.project === 'string' ? value.project : '',
        eventId: typeof value.eventId === 'string' ? value.eventId : '',
      },
      errors,
      warnings,
      nextStep: 'Pass this reference to qa_trace_error with your Error to Test analysis directory.',
    };
  }

  if (kind === 'browser-error-log/v1') {
    const events = Array.isArray(value.events) ? value.events : [];
    if (events.length === 0) warnings.push({ severity: 'warning', path: '$.events', message: 'events array is empty.' });
    const projects = new Set<string>();
    const seenRefs = new Set<string>();
    events.forEach((evt, idx) => {
      const p = `$.events[${idx}]`;
      if (!isRecord(evt)) {
        errors.push({ severity: 'error', path: p, message: 'Event entry must be an object.' });
        return;
      }
      if (!nonEmptyString(evt.project)) errors.push({ severity: 'error', path: `${p}.project`, message: 'project is required.' });
      else projects.add(evt.project);
      if (!nonEmptyString(evt.eventId)) errors.push({ severity: 'error', path: `${p}.eventId`, message: 'eventId is required.' });
      if (!nonEmptyString(evt.type)) errors.push({ severity: 'error', path: `${p}.type`, message: 'type is required.' });
      else if (!BEL_EVENT_TYPES.has(evt.type)) warnings.push({ severity: 'warning', path: `${p}.type`, message: `Non-standard event type "${evt.type}".` });
      if (!nonEmptyString(evt.message)) errors.push({ severity: 'error', path: `${p}.message`, message: 'message is required.' });
      if (evt.timestamp !== undefined && typeof evt.timestamp !== 'string' && typeof evt.timestamp !== 'number') {
        errors.push({ severity: 'error', path: `${p}.timestamp`, message: 'timestamp must be an ISO string or epoch number.' });
      }
      if (nonEmptyString(evt.project) && nonEmptyString(evt.eventId)) {
        const key = `${evt.project}::${evt.eventId}`;
        if (seenRefs.has(key)) warnings.push({ severity: 'warning', path: `${p}.eventId`, message: `Duplicate event reference ${key}.` });
        seenRefs.add(key);
      }
      scanSensitiveKeys(evt, p, warnings);
    });
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid Browser Error Log v1 export (${events.length} events, ${projects.size} projects).` : `Invalid Browser Error Log v1 export (${errors.length} errors).`,
      metadata: { eventCount: events.length, projectCount: projects.size },
      errors,
      warnings,
      nextStep: 'Run qa_analyze_errors to group observations and generate regression test candidates.',
    };
  }

  if (kind === 'error-to-test/profile-1') {
    const scenarios = value.scenarios;
    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      errors.push({ severity: 'error', path: '$.scenarios', message: 'scenarios must be a non-empty array.' });
    } else {
      const ids = new Set<string>();
      scenarios.forEach((sc, idx) => {
        const p = `$.scenarios[${idx}]`;
        if (!isRecord(sc)) {
          errors.push({ severity: 'error', path: p, message: 'Scenario must be an object.' });
          return;
        }
        if (!nonEmptyString(sc.id)) errors.push({ severity: 'error', path: `${p}.id`, message: 'id is required.' });
        else if (ids.has(sc.id)) errors.push({ severity: 'error', path: `${p}.id`, message: `Duplicate scenario id "${sc.id}".` });
        else ids.add(sc.id);
        if (!isRecord(sc.match)) errors.push({ severity: 'error', path: `${p}.match`, message: 'match object is required.' });
        if (!Array.isArray(sc.steps) || sc.steps.length === 0) errors.push({ severity: 'error', path: `${p}.steps`, message: 'steps must be a non-empty array.' });
        if (sc.setupConfirmed !== true) warnings.push({ severity: 'warning', path: `${p}.setupConfirmed`, message: 'setupConfirmed is not true; candidate will remain blocked until human review.' });
      });
    }
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid Error to Test profile (${Array.isArray(scenarios) ? scenarios.length : 0} scenarios).` : `Invalid Error to Test profile (${errors.length} errors).`,
      metadata: { scenarioCount: Array.isArray(scenarios) ? scenarios.length : 0 },
      errors,
      warnings,
      nextStep: 'Pass this profile to qa_analyze_errors alongside an error export.',
    };
  }

  if (kind === 'flow-qa/suite-1') {
    if (!nonEmptyString(value.id)) errors.push({ severity: 'error', path: '$.id', message: 'Suite id is required.' });
    const cases = value.cases;
    if (!Array.isArray(cases) || cases.length === 0) {
      errors.push({ severity: 'error', path: '$.cases', message: 'cases must be a non-empty array.' });
    } else {
      const ids = new Set<string>();
      cases.forEach((c, idx) => {
        const p = `$.cases[${idx}]`;
        if (!isRecord(c)) {
          errors.push({ severity: 'error', path: p, message: 'Case must be an object.' });
          return;
        }
        if (!nonEmptyString(c.id)) errors.push({ severity: 'error', path: `${p}.id`, message: 'Case id is required.' });
        else if (ids.has(c.id)) errors.push({ severity: 'error', path: `${p}.id`, message: `Duplicate case id "${c.id}".` });
        else ids.add(c.id);
        if (!Array.isArray(c.steps) || c.steps.length === 0) errors.push({ severity: 'error', path: `${p}.steps`, message: 'Case steps must be non-empty.' });
        if (Array.isArray(c.questions) && c.questions.length > 0) {
          warnings.push({ severity: 'warning', path: `${p}.questions`, message: `Case "${String(c.id)}" has ${c.questions.length} unresolved question(s) and will be blocked from execution.` });
        }
      });
    }
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid Flow QA suite "${value.id}" (${Array.isArray(cases) ? cases.length : 0} cases).` : `Invalid Flow QA suite (${errors.length} errors).`,
      metadata: {
        suiteId: typeof value.id === 'string' ? value.id : '',
        caseCount: Array.isArray(cases) ? cases.length : 0,
      },
      errors,
      warnings,
      nextStep: 'Run qa_run_flow against a configured workspace target.',
    };
  }

  if (kind === 'flow-qa/report-1') {
    if (!nonEmptyString(value.runId)) errors.push({ severity: 'error', path: '$.runId', message: 'runId is required.' });
    if (!nonEmptyString(value.suiteId)) errors.push({ severity: 'error', path: '$.suiteId', message: 'suiteId is required.' });
    if (typeof value.suiteHash !== 'string' || !SHA256_RE.test(value.suiteHash)) {
      errors.push({ severity: 'error', path: '$.suiteHash', message: 'suiteHash must be a 64-character lowercase SHA-256 hex digest.' });
    }
    const cases = value.cases;
    let passed = 0;
    let failed = 0;
    if (!Array.isArray(cases)) {
      errors.push({ severity: 'error', path: '$.cases', message: 'cases must be an array.' });
    } else {
      cases.forEach((c, idx) => {
        const p = `$.cases[${idx}]`;
        if (!isRecord(c) || !nonEmptyString(c.id) || !nonEmptyString(c.status)) {
          errors.push({ severity: 'error', path: p, message: 'Each report case must have id and status.' });
          return;
        }
        if (c.status === 'passed') passed++;
        else if (c.status === 'failed' || c.status === 'error') failed++;
      });
    }
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid Flow QA report (${passed} passed, ${failed} failed/error).` : `Invalid Flow QA report (${errors.length} errors).`,
      metadata: {
        runId: typeof value.runId === 'string' ? value.runId : '',
        suiteId: typeof value.suiteId === 'string' ? value.suiteId : '',
        suiteHash: typeof value.suiteHash === 'string' ? value.suiteHash : '',
        passed,
        failed,
      },
      errors,
      warnings,
      nextStep: 'Compare with qa_compare_runs or record a replay with qa_record_replay.',
    };
  }

  if (kind === 'flow-qa/journey-report-1') {
    if (!nonEmptyString(value.journeyId)) errors.push({ severity: 'error', path: '$.journeyId', message: 'journeyId is required.' });
    const steps = value.steps;
    if (!Array.isArray(steps) || steps.length === 0) {
      errors.push({ severity: 'error', path: '$.steps', message: 'steps must be a non-empty array.' });
    }
    return {
      valid: errors.length === 0,
      kind,
      summary: errors.length === 0 ? `Valid Flow QA journey report "${value.journeyId}" (${Array.isArray(steps) ? steps.length : 0} steps).` : `Invalid Flow QA journey report (${errors.length} errors).`,
      metadata: {
        journeyId: typeof value.journeyId === 'string' ? value.journeyId : '',
        stepCount: Array.isArray(steps) ? steps.length : 0,
      },
      errors,
      warnings,
      nextStep: 'Record a stitched MP4 with qa_record_replay (format: "mp4").',
    };
  }

  if (kind === 'perf-median/report-1') {
    if (!nonEmptyString(value.url)) {
      errors.push({ severity: 'error', path: '$.url', message: 'url must be a non-empty string.' });
    }
    if (typeof value.preset !== 'string' || !PERF_PRESETS.has(value.preset)) {
      errors.push({ severity: 'error', path: '$.preset', message: 'preset must be "mobile" or "desktop".' });
    }
    if (!isRecord(value.environment)) {
      errors.push({ severity: 'error', path: '$.environment', message: 'environment object is required.' });
    } else if (!nonEmptyString(value.environment.fingerprint)) {
      errors.push({ severity: 'error', path: '$.environment.fingerprint', message: 'environment.fingerprint must be a non-empty string.' });
    }

    const runs = value.runs;
    if (!Array.isArray(runs) || runs.length === 0) {
      errors.push({ severity: 'error', path: '$.runs', message: 'runs must be a non-empty array.' });
    } else {
      runs.forEach((run, idx) => {
        const p = `$.runs[${idx}]`;
        if (!isRecord(run)) {
          errors.push({ severity: 'error', path: p, message: 'Each run must be an object.' });
          return;
        }
        if (!isRecord(run.scores) || !isFiniteNumber(run.scores.performance)) {
          errors.push({ severity: 'error', path: `${p}.scores.performance`, message: 'scores.performance must be a finite number.' });
        }
        if (!isRecord(run.vitals)) {
          errors.push({ severity: 'error', path: `${p}.vitals`, message: 'vitals object is required.' });
        } else {
          for (const key of ['fcpMs', 'lcpMs', 'tbtMs', 'cls', 'speedIndexMs'] as const) {
            const value = run.vitals[key];
            if (!isFiniteNumber(value) || value < 0 || ((key === 'fcpMs' || key === 'lcpMs') && value === 0)) {
              errors.push({ severity: 'error', path: `${p}.vitals.${key}`, message: `vitals.${key} must be a ${key === 'fcpMs' || key === 'lcpMs' ? 'positive' : 'non-negative'} finite number.` });
            }
          }
        }
        if (!isRecord(run.transferBytes) || !isFiniteNumber(run.transferBytes.total)) {
          errors.push({ severity: 'error', path: `${p}.transferBytes.total`, message: 'transferBytes.total must be a finite number.' });
        }
      });
      if (runs.length === 1) {
        warnings.push({ severity: 'warning', path: '$.runs', message: 'Single run provides no median/IQR noise reduction; 3+ runs are recommended.' });
      }
    }

    let perfMedian = 0;
    let lcpMedian = 0;
    let totalTransferMedian = 0;
    if (!isRecord(value.summary)) {
      errors.push({ severity: 'error', path: '$.summary', message: 'summary object is required.' });
    } else {
      const pMed = getMetricMedian(value.summary.scores, 'performance');
      if (pMed === null) {
        errors.push({ severity: 'error', path: '$.summary.scores.performance.median', message: 'summary.scores.performance.median must be a finite number.' });
      } else {
        perfMedian = pMed;
      }

      if (!isRecord(value.summary.vitals)) {
        errors.push({ severity: 'error', path: '$.summary.vitals', message: 'summary.vitals object is required.' });
      } else {
        for (const key of ['fcpMs', 'lcpMs', 'tbtMs', 'cls', 'speedIndexMs'] as const) {
          const med = getMetricMedian(value.summary.vitals, key);
          if (med === null || med < 0 || ((key === 'fcpMs' || key === 'lcpMs') && med === 0)) {
            errors.push({ severity: 'error', path: `$.summary.vitals.${key}.median`, message: `summary.vitals.${key}.median must be a ${key === 'fcpMs' || key === 'lcpMs' ? 'positive' : 'non-negative'} finite number.` });
          } else if (key === 'lcpMs') {
            lcpMedian = med;
          }
        }
      }

      const tbMed = getMetricMedian(value.summary.transferBytes, 'total');
      if (tbMed === null) {
        errors.push({ severity: 'error', path: '$.summary.transferBytes.total.median', message: 'summary.transferBytes.total.median must be a finite number.' });
      } else {
        totalTransferMedian = tbMed;
      }
    }

    const runCount = Array.isArray(runs) ? runs.length : 0;
    return {
      valid: errors.length === 0,
      kind,
      summary:
        errors.length === 0
          ? `Valid perf-median report (${String(value.preset)}, ${runCount} runs, performance median ${perfMedian}, LCP ${lcpMedian} ms).`
          : `Invalid perf-median report (${errors.length} errors).`,
      metadata: {
        preset: typeof value.preset === 'string' ? value.preset : '',
        url: typeof value.url === 'string' ? value.url : '',
        runCount,
        performanceMedian: perfMedian,
        lcpMsMedian: lcpMedian,
        totalTransferBytesMedian: totalTransferMedian,
      },
      errors,
      warnings,
      nextStep: 'Pair with a perf-median/budget-1 file or compare baseline vs current with qa_measure_perf.',
    };
  }

  if (kind === 'perf-median/budget-1') {
    let thresholdCount = 0;
    let hasAbsoluteThresholds = false;
    let hasDeltaThresholds = false;
    for (const [key, val] of Object.entries(value)) {
      if (key === 'schemaVersion') continue;
      const isAbs = PERF_BUDGET_ABSOLUTE_KEYS.has(key);
      const isDelta = PERF_BUDGET_DELTA_KEYS.has(key);
      if (!isAbs && !isDelta) {
        const match = PERF_BUDGET_KEY_BY_LOWERCASE.get(key.toLowerCase());
        const hint = match ? ` Did you mean "${match}"?` : '';
        errors.push({ severity: 'error', path: `$.${key}`, message: `Unknown budget key ${JSON.stringify(key)}.${hint}` });
        continue;
      }
      if (val === undefined) continue;
      if (!isFiniteNumber(val)) {
        errors.push({ severity: 'error', path: `$.${key}`, message: `Budget threshold "${key}" must be a finite number.` });
        continue;
      }
      if (val < 0) {
        errors.push({ severity: 'error', path: `$.${key}`, message: `Budget threshold "${key}" must be >= 0.` });
        continue;
      }
      if (PERF_BUDGET_SCORE_KEYS.has(key) && val > 100) {
        errors.push({ severity: 'error', path: `$.${key}`, message: `Score threshold "${key}" must be between 0 and 100.` });
        continue;
      }
      thresholdCount++;
      if (isAbs) hasAbsoluteThresholds = true;
      if (isDelta) hasDeltaThresholds = true;
    }
    if (thresholdCount === 0 && errors.length === 0) {
      warnings.push({ severity: 'warning', path: '$', message: 'Budget defines no threshold rules.' });
    }
    return {
      valid: errors.length === 0,
      kind,
      summary:
        errors.length === 0
          ? `Valid perf-median budget (${thresholdCount} threshold rule(s)).`
          : `Invalid perf-median budget (${errors.length} errors).`,
      metadata: {
        thresholdCount,
        hasAbsoluteThresholds,
        hasDeltaThresholds,
      },
      errors,
      warnings,
      nextStep: 'Pair with a perf-median/report-1 file or pass as budgetPath to qa_measure_perf.',
    };
  }

  if (kind === 'a11y-gate/report-1') {
    if (!nonEmptyString(value.generatedAt)) {
      errors.push({ severity: 'error', path: '$.generatedAt', message: 'generatedAt must be a non-empty string.' });
    }
    if (!nonEmptyString(value.origin)) {
      errors.push({ severity: 'error', path: '$.origin', message: 'origin must be a non-empty string.' });
    }

    const targets = value.targets;
    if (!Array.isArray(targets)) {
      errors.push({ severity: 'error', path: '$.targets', message: 'targets must be an array.' });
    } else {
      if (targets.length === 0) {
        warnings.push({ severity: 'warning', path: '$.targets', message: 'targets array is empty.' });
      }
      targets.forEach((t, idx) => {
        const p = `$.targets[${idx}]`;
        if (!isRecord(t)) {
          errors.push({ severity: 'error', path: p, message: 'Each scan target must be an object.' });
          return;
        }
        if (!nonEmptyString(t.route)) errors.push({ severity: 'error', path: `${p}.route`, message: 'route is required.' });
        if (typeof t.theme !== 'string' || !A11Y_THEMES.has(t.theme)) {
          errors.push({ severity: 'error', path: `${p}.theme`, message: 'theme must be "light" or "dark".' });
        }
        if (!nonEmptyString(t.viewport)) errors.push({ severity: 'error', path: `${p}.viewport`, message: 'viewport is required.' });
        if (t.evaluatedRules !== undefined && (!Array.isArray(t.evaluatedRules) || !t.evaluatedRules.every(nonEmptyString))) {
          errors.push({ severity: 'error', path: `${p}.evaluatedRules`, message: 'evaluatedRules must contain only non-empty rule IDs.' });
        }
        if (t.violationCount !== undefined && (!Number.isInteger(t.violationCount) || (t.violationCount as number) < 0)) {
          errors.push({ severity: 'error', path: `${p}.violationCount`, message: 'violationCount must be a non-negative integer.' });
        }
      });
    }

    const violations = value.violations;
    if (!Array.isArray(violations)) {
      errors.push({ severity: 'error', path: '$.violations', message: 'violations must be an array.' });
    } else {
      violations.forEach((v, idx) => {
        const p = `$.violations[${idx}]`;
        if (!isRecord(v)) {
          errors.push({ severity: 'error', path: p, message: 'Each violation must be an object.' });
          return;
        }
        if (!nonEmptyString(v.fingerprint)) errors.push({ severity: 'error', path: `${p}.fingerprint`, message: 'fingerprint is required.' });
        if (!nonEmptyString(v.route)) errors.push({ severity: 'error', path: `${p}.route`, message: 'route is required.' });
        if (typeof v.theme !== 'string' || !A11Y_THEMES.has(v.theme)) {
          errors.push({ severity: 'error', path: `${p}.theme`, message: 'theme must be "light" or "dark".' });
        }
        if (!nonEmptyString(v.viewport)) errors.push({ severity: 'error', path: `${p}.viewport`, message: 'viewport is required.' });
        if (!nonEmptyString(v.ruleId)) errors.push({ severity: 'error', path: `${p}.ruleId`, message: 'ruleId is required.' });
        if (typeof v.impact !== 'string' || !A11Y_IMPACTS.has(v.impact)) {
          errors.push({
            severity: 'error',
            path: `${p}.impact`,
            message: 'impact must be one of "minor", "moderate", "serious", "critical", or "unknown".',
          });
        }
        if (!isStringArray(v.target)) {
          errors.push({ severity: 'error', path: `${p}.target`, message: 'target must be an array of selector strings.' });
        }
      });
    }

    let totalViolations = Array.isArray(violations) ? violations.length : 0;
    if (!isRecord(value.summary)) {
      errors.push({ severity: 'error', path: '$.summary', message: 'summary object is required.' });
    } else if (!Number.isInteger(value.summary.totalViolations) || (value.summary.totalViolations as number) < 0) {
      errors.push({
        severity: 'error',
        path: '$.summary.totalViolations',
        message: 'summary.totalViolations must be a non-negative integer.',
      });
    } else {
      totalViolations = value.summary.totalViolations as number;
      if (Array.isArray(violations) && totalViolations !== violations.length) {
        warnings.push({
          severity: 'warning',
          path: '$.summary.totalViolations',
          message: `summary.totalViolations (${totalViolations}) differs from violations.length (${violations.length}).`,
        });
      }
    }

    const targetCount = Array.isArray(targets) ? targets.length : 0;
    const violationCount = Array.isArray(violations) ? violations.length : 0;
    return {
      valid: errors.length === 0,
      kind,
      summary:
        errors.length === 0
          ? `Valid a11y-gate report (${targetCount} targets, ${totalViolations} violations).`
          : `Invalid a11y-gate report (${errors.length} errors).`,
      metadata: {
        origin: typeof value.origin === 'string' ? value.origin : '',
        targetCount,
        violationCount,
        totalViolations,
      },
      errors,
      warnings,
      nextStep: 'Pair with an a11y-gate/baseline-1 file or run qa_check_a11y to evaluate regressions and waivers.',
    };
  }

  if (kind === 'a11y-gate/baseline-1') {
    if (!nonEmptyString(value.generatedAt)) {
      errors.push({ severity: 'error', path: '$.generatedAt', message: 'generatedAt must be a non-empty string.' });
    }

    const baselineEntries = value.entries;
    const seenFingerprints = new Set<string>();
    if (!Array.isArray(baselineEntries)) {
      errors.push({ severity: 'error', path: '$.entries', message: 'entries must be an array.' });
    } else {
      baselineEntries.forEach((entry, idx) => {
        const p = `$.entries[${idx}]`;
        if (!isRecord(entry)) {
          errors.push({ severity: 'error', path: p, message: 'Each baseline entry must be an object.' });
          return;
        }
        if (!nonEmptyString(entry.fingerprint)) {
          errors.push({ severity: 'error', path: `${p}.fingerprint`, message: 'fingerprint is required.' });
        } else if (seenFingerprints.has(entry.fingerprint)) {
          warnings.push({
            severity: 'warning',
            path: `${p}.fingerprint`,
            message: `Duplicate baseline fingerprint "${entry.fingerprint}".`,
          });
        } else {
          seenFingerprints.add(entry.fingerprint);
        }
        if (!nonEmptyString(entry.route)) errors.push({ severity: 'error', path: `${p}.route`, message: 'route is required.' });
        if (typeof entry.theme !== 'string' || !A11Y_THEMES.has(entry.theme)) {
          errors.push({ severity: 'error', path: `${p}.theme`, message: 'theme must be "light" or "dark".' });
        }
        if (!nonEmptyString(entry.viewport)) errors.push({ severity: 'error', path: `${p}.viewport`, message: 'viewport is required.' });
        if (!nonEmptyString(entry.ruleId)) errors.push({ severity: 'error', path: `${p}.ruleId`, message: 'ruleId is required.' });
        if (typeof entry.impact !== 'string' || !A11Y_IMPACTS.has(entry.impact)) {
          errors.push({
            severity: 'error',
            path: `${p}.impact`,
            message: 'impact must be one of "minor", "moderate", "serious", "critical", or "unknown".',
          });
        }
        if (!isStringArray(entry.target)) {
          errors.push({ severity: 'error', path: `${p}.target`, message: 'target must be an array of selector strings.' });
        }
      });
    }

    let waiverCount = 0;
    let expiredWaiverCount = 0;
    const nowMs = Date.now();
    if (value.waivers !== undefined) {
      if (!Array.isArray(value.waivers)) {
        errors.push({ severity: 'error', path: '$.waivers', message: 'waivers must be an array when provided.' });
      } else {
        waiverCount = value.waivers.length;
        value.waivers.forEach((waiver, idx) => {
          const p = `$.waivers[${idx}]`;
          if (!isRecord(waiver)) {
            errors.push({ severity: 'error', path: p, message: 'Each waiver must be an object.' });
            return;
          }
          if (!nonEmptyString(waiver.reason)) {
            errors.push({ severity: 'error', path: `${p}.reason`, message: 'reason must be a non-empty string.' });
          }
          const hasMatcher =
            nonEmptyString(waiver.fingerprint) ||
            nonEmptyString(waiver.ruleId) ||
            nonEmptyString(waiver.route) ||
            nonEmptyString(waiver.selector);
          if (!hasMatcher) {
            errors.push({
              severity: 'error',
              path: p,
              message: 'Waiver must specify at least one matcher (fingerprint, ruleId, route, or selector).',
            });
          }
          if (waiver.expiresAt !== undefined) {
            if (!nonEmptyString(waiver.expiresAt)) {
              errors.push({
                severity: 'error',
                path: `${p}.expiresAt`,
                message: 'expiresAt must be a non-empty ISO date string.',
              });
            } else {
              const expiresMs = parseIsoExpirationMs(waiver.expiresAt);
              if (expiresMs === null) {
                errors.push({
                  severity: 'error',
                  path: `${p}.expiresAt`,
                  message: `Invalid ISO date "${waiver.expiresAt}" for expiresAt.`,
                });
              } else if (expiresMs < nowMs) {
                expiredWaiverCount++;
                const label = nonEmptyString(waiver.id) ? ` "${waiver.id}"` : '';
                warnings.push({
                  severity: 'warning',
                  path: `${p}.expiresAt`,
                  message: `Waiver${label} expired at ${waiver.expiresAt}.`,
                });
              }
            }
          }
        });
      }
    }

    const entryCount = Array.isArray(baselineEntries) ? baselineEntries.length : 0;
    return {
      valid: errors.length === 0,
      kind,
      summary:
        errors.length === 0
          ? `Valid a11y-gate baseline (${entryCount} entries, ${waiverCount} waivers${expiredWaiverCount > 0 ? `, ${expiredWaiverCount} expired` : ''}).`
          : `Invalid a11y-gate baseline (${errors.length} errors).`,
      metadata: {
        entryCount,
        waiverCount,
        expiredWaiverCount,
      },
      errors,
      warnings,
      nextStep: 'Pair with an a11y-gate/report-1 file or pass as baselinePath to qa_check_a11y.',
    };
  }

  // webview-bridge-mock/timeline-1
  if (!nonEmptyString(value.exportedAt)) {
    errors.push({ severity: 'error', path: '$.exportedAt', message: 'exportedAt must be a non-empty string.' });
  }
  if (!isRecord(value.safeArea)) {
    errors.push({ severity: 'error', path: '$.safeArea', message: 'safeArea object is required.' });
  } else {
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      if (!isFiniteNumber(value.safeArea[side]) || (value.safeArea[side] as number) < 0) {
        errors.push({ severity: 'error', path: `$.safeArea.${side}`, message: `safeArea.${side} must be a non-negative finite number.` });
      }
    }
  }
  if (value.maxTimelineEntries !== undefined && (!Number.isInteger(value.maxTimelineEntries) || (value.maxTimelineEntries as number) < 1)) {
    errors.push({ severity: 'error', path: '$.maxTimelineEntries', message: 'maxTimelineEntries must be a positive integer.' });
  }
  if (value.totalRecorded !== undefined && (!Number.isInteger(value.totalRecorded) || (value.totalRecorded as number) < 0)) {
    errors.push({ severity: 'error', path: '$.totalRecorded', message: 'totalRecorded must be a non-negative integer.' });
  }
  let evictedCount = 0;
  if (value.evictedCount !== undefined) {
    if (!Number.isInteger(value.evictedCount) || (value.evictedCount as number) < 0) {
      errors.push({ severity: 'error', path: '$.evictedCount', message: 'evictedCount must be a non-negative integer.' });
    } else {
      evictedCount = value.evictedCount as number;
      if (evictedCount > 0) {
        warnings.push({
          severity: 'warning',
          path: '$.evictedCount',
          message: `${evictedCount} timeline entry/entries were evicted due to maxTimelineEntries cap.`,
        });
      }
    }
  }

  const entries = value.entries;
  let errorCount = 0;
  if (!Array.isArray(entries)) {
    errors.push({ severity: 'error', path: '$.entries', message: 'entries must be an array.' });
  } else {
    entries.forEach((entry, idx) => {
      const p = `$.entries[${idx}]`;
      if (!isRecord(entry)) {
        errors.push({ severity: 'error', path: p, message: 'Timeline entry must be an object.' });
        return;
      }
      if (!nonEmptyString(entry.id)) errors.push({ severity: 'error', path: `${p}.id`, message: 'id is required.' });
      if (!Number.isInteger(entry.seq) || (entry.seq as number) < 0) {
        errors.push({ severity: 'error', path: `${p}.seq`, message: 'seq must be a non-negative integer.' });
      }
      if (!nonEmptyString(entry.timestamp)) errors.push({ severity: 'error', path: `${p}.timestamp`, message: 'timestamp is required.' });
      if (typeof entry.direction !== 'string' || !BRIDGE_DIRECTIONS.has(entry.direction)) {
        errors.push({ severity: 'error', path: `${p}.direction`, message: 'direction must be "web->native" or "native->web".' });
      }
      if (typeof entry.adapter !== 'string' || !BRIDGE_ADAPTERS.has(entry.adapter)) {
        errors.push({
          severity: 'error',
          path: `${p}.adapter`,
          message: 'adapter must be one of "ios-webkit", "android-interface", "rn-webview", or "native-reply".',
        });
      }
      if (!nonEmptyString(entry.channel)) errors.push({ severity: 'error', path: `${p}.channel`, message: 'channel is required.' });
      if (typeof entry.status !== 'string' || !BRIDGE_STATUSES.has(entry.status)) {
        errors.push({ severity: 'error', path: `${p}.status`, message: 'status must be "ok" or "error".' });
      } else if (entry.status === 'error') {
        errorCount++;
      }
      if (entry.durationMs !== undefined && (!isFiniteNumber(entry.durationMs) || (entry.durationMs as number) < 0)) {
        errors.push({ severity: 'error', path: `${p}.durationMs`, message: 'durationMs must be a non-negative finite number.' });
      }
      scanSensitiveKeys(entry, p, warnings);
    });
  }

  const entryCount = Array.isArray(entries) ? entries.length : 0;
  return {
    valid: errors.length === 0,
    kind,
    summary:
      errors.length === 0
        ? `Valid WebView bridge timeline (${entryCount} entries, ${errorCount} errors, ${evictedCount} evicted).`
        : `Invalid WebView bridge timeline (${errors.length} errors).`,
    metadata: {
      entryCount,
      errorCount,
      evictedCount,
      activeScenario: typeof value.activeScenario === 'string' ? value.activeScenario : '',
    },
    errors,
    warnings,
    nextStep: 'Run qa_check_bridge_timeline to enforce expectedChannels, maxLatencyMs, error, and eviction gates.',
  };
}

export function validateContractPairJson(primaryJson: string, secondaryJson: string): PairValidationResult {
  const pParsed = parseJsonInput(primaryJson);
  const sParsed = parseJsonInput(secondaryJson);
  const primary = pParsed.ok ? validateContractValue(pParsed.value) : validateContractJson(primaryJson);
  const secondary = sParsed.ok ? validateContractValue(sParsed.value) : validateContractJson(secondaryJson);
  const crossErrors: ContractIssue[] = [];
  const crossWarnings: ContractIssue[] = [];

  if (!pParsed.ok || !sParsed.ok || !isRecord(pParsed.value) || !isRecord(sParsed.value)) {
    return {
      valid: false,
      pairKind: 'unsupported',
      primary,
      secondary,
      crossErrors: [{ severity: 'error', path: '$', message: 'Both inputs must be valid JSON objects to run a pair check.' }],
      crossWarnings,
      summary: 'Pair check skipped due to JSON parse errors.',
    };
  }

  const kinds = new Set([primary.kind, secondary.kind]);
  if (kinds.has('flow-qa/suite-1') && kinds.has('flow-qa/report-1')) {
    const suite = (primary.kind === 'flow-qa/suite-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const report = (primary.kind === 'flow-qa/report-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    if (suite.id !== report.suiteId) {
      crossErrors.push({ severity: 'error', path: '$.suiteId', message: `Report suiteId "${String(report.suiteId)}" does not match suite id "${String(suite.id)}".` });
    }
    const suiteCaseIds = new Set(Array.isArray(suite.cases) ? suite.cases.map(c => (isRecord(c) ? String(c.id) : '')) : []);
    const reportCases = Array.isArray(report.cases) ? report.cases : [];
    for (const rc of reportCases) {
      if (isRecord(rc) && typeof rc.id === 'string' && !suiteCaseIds.has(rc.id)) {
        crossErrors.push({ severity: 'error', path: `$.cases[${rc.id}]`, message: `Report case "${rc.id}" is missing from suite.json.` });
      }
    }
    const valid = primary.valid && secondary.valid && crossErrors.length === 0;
    return {
      valid,
      pairKind: 'suite+report',
      primary,
      secondary,
      crossErrors,
      crossWarnings,
      summary: valid ? 'suite.json and qa-report.json match cleanly.' : 'suite.json and qa-report.json mismatch detected.',
    };
  }

  if (kinds.has('browser-error-log/v1') && kinds.has('browser-error-log/reference')) {
    const exportObj = (primary.kind === 'browser-error-log/v1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const refObj = (primary.kind === 'browser-error-log/reference' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const events = Array.isArray(exportObj.events) ? exportObj.events : [];
    const exact = events.filter(e => isRecord(e) && e.project === refObj.project && e.eventId === refObj.eventId);
    const sameEventOtherProject = events.filter(e => isRecord(e) && e.project !== refObj.project && e.eventId === refObj.eventId);
    if (exact.length === 0) {
      crossErrors.push({
        severity: 'error',
        path: '$.events',
        message: sameEventOtherProject.length > 0
          ? `Event "${String(refObj.eventId)}" exists under another project, not "${String(refObj.project)}".`
          : `Reference (${String(refObj.project)} / ${String(refObj.eventId)}) was not found in errors.json.`,
      });
    }
    const valid = primary.valid && secondary.valid && crossErrors.length === 0;
    return {
      valid,
      pairKind: 'errors+reference',
      primary,
      secondary,
      crossErrors,
      crossWarnings,
      summary: valid ? `Matched ${exact.length} event(s) for ${String(refObj.project)} / ${String(refObj.eventId)}.` : 'Event reference lookup failed.',
    };
  }

  if (kinds.has('browser-error-log/v1') && kinds.has('error-to-test/profile-1')) {
    const exportObj = (primary.kind === 'browser-error-log/v1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const profileObj = (primary.kind === 'error-to-test/profile-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const events = Array.isArray(exportObj.events) ? exportObj.events.filter(isRecord) : [];
    const scenarios = Array.isArray(profileObj.scenarios) ? profileObj.scenarios.filter(isRecord) : [];
    let matchedCount = 0;
    for (const sc of scenarios) {
      const m = isRecord(sc.match) ? sc.match : {};
      const msgNeedle = typeof m.messageIncludes === 'string' ? m.messageIncludes : null;
      const hit = events.some(e => (!msgNeedle || (typeof e.message === 'string' && e.message.includes(msgNeedle))));
      if (hit) matchedCount++;
    }
    if (matchedCount === 0 && scenarios.length > 0 && events.length > 0) {
      crossWarnings.push({ severity: 'warning', path: '$.scenarios', message: 'None of the profile scenarios matched the supplied error messages.' });
    }
    const valid = primary.valid && secondary.valid && crossErrors.length === 0;
    return {
      valid,
      pairKind: 'errors+profile',
      primary,
      secondary,
      crossErrors,
      crossWarnings,
      summary: valid ? `Profile checked against export (${matchedCount}/${scenarios.length} scenarios matched).` : 'errors.json + profile.json validation failed.',
    };
  }

  if (kinds.has('perf-median/report-1') && kinds.has('perf-median/budget-1')) {
    const reportObj = (primary.kind === 'perf-median/report-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const budgetObj = (primary.kind === 'perf-median/budget-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const summaryObj = isRecord(reportObj.summary) ? reportObj.summary : {};

    const checkMin = (budgetKey: string, metricLabel: string, actual: number | null, unit: string) => {
      const limit = budgetObj[budgetKey];
      if (!isFiniteNumber(limit)) return;
      if (actual === null) {
        crossErrors.push({ severity: 'error', path: `$.${budgetKey}`, message: `${metricLabel} was not measured. Cannot evaluate ${budgetKey}.` });
        return;
      }
      if (actual < limit) {
        crossErrors.push({
          severity: 'error',
          path: `$.${budgetKey}`,
          message: `${metricLabel} median ${actual}${unit} is below minimum budget ${limit}${unit}.`,
        });
      }
    };

    const checkMax = (budgetKey: string, metricLabel: string, actual: number | null, unit: string) => {
      const limit = budgetObj[budgetKey];
      if (!isFiniteNumber(limit)) return;
      if (actual === null) {
        crossErrors.push({ severity: 'error', path: `$.${budgetKey}`, message: `${metricLabel} was not measured. Cannot evaluate ${budgetKey}.` });
        return;
      }
      if (actual > limit) {
        crossErrors.push({
          severity: 'error',
          path: `$.${budgetKey}`,
          message: `${metricLabel} median ${actual}${unit} exceeds maximum budget ${limit}${unit}.`,
        });
      }
    };

    const bytesToKb = (bytes: number | null): number | null => (bytes === null ? null : roundTo(bytes / 1024, 2));

    checkMin('minPerformanceScore', 'performance', getMetricMedian(summaryObj.scores, 'performance'), ' pts');
    checkMin('minAccessibilityScore', 'accessibility', getMetricMedian(summaryObj.scores, 'accessibility'), ' pts');
    checkMin('minBestPracticesScore', 'bestPractices', getMetricMedian(summaryObj.scores, 'bestPractices'), ' pts');
    checkMax('maxFcpMs', 'fcpMs', getMetricMedian(summaryObj.vitals, 'fcpMs'), ' ms');
    checkMax('maxLcpMs', 'lcpMs', getMetricMedian(summaryObj.vitals, 'lcpMs'), ' ms');
    checkMax('maxTbtMs', 'tbtMs', getMetricMedian(summaryObj.vitals, 'tbtMs'), ' ms');
    checkMax('maxCls', 'cls', getMetricMedian(summaryObj.vitals, 'cls'), '');
    checkMax('maxSpeedIndexMs', 'speedIndexMs', getMetricMedian(summaryObj.vitals, 'speedIndexMs'), ' ms');
    checkMax('maxTotalTransferKB', 'totalTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'total')), ' KB');
    checkMax('maxScriptTransferKB', 'scriptTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'script')), ' KB');
    checkMax('maxStylesheetTransferKB', 'stylesheetTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'stylesheet')), ' KB');
    checkMax('maxFontTransferKB', 'fontTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'font')), ' KB');
    checkMax('maxImageTransferKB', 'imageTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'image')), ' KB');
    checkMax('maxMediaTransferKB', 'mediaTransferKB', bytesToKb(getMetricMedian(summaryObj.transferBytes, 'media')), ' KB');

    const deltaKeysPresent = Object.keys(budgetObj).filter(k => PERF_BUDGET_DELTA_KEYS.has(k) && budgetObj[k] !== undefined);
    if (deltaKeysPresent.length > 0) {
      crossWarnings.push({
        severity: 'warning',
        path: '$',
        message: `Delta budget threshold(s) (${deltaKeysPresent.join(', ')}) require a baseline vs current comparison via qa_measure_perf.`,
      });
    }

    const valid = primary.valid && secondary.valid && crossErrors.length === 0;
    return {
      valid,
      pairKind: 'perf-report+budget',
      primary,
      secondary,
      crossErrors,
      crossWarnings,
      summary: valid
        ? 'Performance report medians satisfy all absolute budget thresholds.'
        : crossErrors.length > 0
          ? `Performance report violated ${crossErrors.length} budget threshold(s).`
          : 'perf-median report + budget validation failed.',
    };
  }

  if (kinds.has('a11y-gate/report-1') && kinds.has('a11y-gate/baseline-1')) {
    const reportObj = (primary.kind === 'a11y-gate/report-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;
    const baselineObj = (primary.kind === 'a11y-gate/baseline-1' ? pParsed.value : sParsed.value) as Record<string, unknown>;

    const rawViolations = Array.isArray(reportObj.violations) ? reportObj.violations.filter(isRecord) : [];
    const dedupedViolations: Record<string, unknown>[] = [];
    const currentFingerprints = new Set<string>();
    for (const v of rawViolations) {
      const fp = nonEmptyString(v.fingerprint) ? v.fingerprint : '';
      if (!fp || currentFingerprints.has(fp)) continue;
      currentFingerprints.add(fp);
      dedupedViolations.push(v);
    }

    const rawEntries = Array.isArray(baselineObj.entries) ? baselineObj.entries.filter(isRecord) : [];
    const baselineTargetByFingerprint = new Map<string, Record<string, unknown>>();
    for (const e of rawEntries) {
      if (nonEmptyString(e.fingerprint) && !baselineTargetByFingerprint.has(e.fingerprint)) {
        baselineTargetByFingerprint.set(e.fingerprint, e);
      }
    }

    const rawWaivers = Array.isArray(baselineObj.waivers) ? baselineObj.waivers : [];
    const activeWaivers: Record<string, unknown>[] = [];
    const nowMs = Date.now();
    let expiredWaiverCount = 0;

    rawWaivers.forEach((waiver, idx) => {
      if (!isRecord(waiver)) return;
      if (nonEmptyString(waiver.expiresAt)) {
        const expiresMs = parseIsoExpirationMs(waiver.expiresAt);
        if (expiresMs !== null && expiresMs < nowMs) {
          expiredWaiverCount++;
          const label = nonEmptyString(waiver.id) ? ` "${waiver.id}"` : '';
          crossErrors.push({
            severity: 'error',
            path: `$.waivers[${idx}].expiresAt`,
            message: `Waiver${label} expired at ${waiver.expiresAt} (reason: ${String(waiver.reason ?? 'unspecified')}).`,
          });
          return;
        }
      }
      activeWaivers.push(waiver);
    });

    let newCount = 0;
    let persistedCount = 0;
    let waivedCount = 0;
    for (const v of dedupedViolations) {
      const fp = String(v.fingerprint);
      const isWaived = activeWaivers.some(w => matchesA11yWaiver(v, w));
      if (isWaived) {
        waivedCount++;
        continue;
      }
      if (baselineTargetByFingerprint.has(fp)) {
        persistedCount++;
      } else {
        newCount++;
        crossErrors.push({
          severity: 'error',
          path: `$.violations[${fp}]`,
          message: `New accessibility violation (${String(v.impact ?? 'unknown')} ${String(v.ruleId ?? 'unknown')} on ${String(v.route ?? '/')} [${String(v.theme ?? '?')}/${String(v.viewport ?? '?')}], fingerprint ${fp}).`,
        });
      }
    }

    const evaluatedRules = new Map<string, Set<string>>();
    if (Array.isArray(reportObj.targets)) {
      for (const target of reportObj.targets) {
        if (!isRecord(target)) continue;
        const key = a11yScanTargetKey(target);
        if (key === null || !Array.isArray(target.evaluatedRules) || !target.evaluatedRules.every(nonEmptyString)) continue;
        const rules = evaluatedRules.get(key) ?? new Set<string>();
        for (const rule of target.evaluatedRules) rules.add(rule);
        evaluatedRules.set(key, rules);
      }
    }

    let resolvedCount = 0;
    let unscannedCount = 0;
    for (const [fp, entry] of baselineTargetByFingerprint) {
      const key = a11yScanTargetKey(entry);
      if (currentFingerprints.has(fp)) continue;
      if (key !== null && nonEmptyString(entry.ruleId) && evaluatedRules.get(key)?.has(entry.ruleId)) {
        resolvedCount++;
      } else {
        unscannedCount++;
      }
    }
    if (unscannedCount > 0) {
      crossWarnings.push({
        severity: 'warning',
        path: '$.targets',
        message: `${unscannedCount} baseline violation(s) lack confirmed rule coverage at the same route, theme and viewport size.`,
      });
    }

    const valid = primary.valid && secondary.valid && crossErrors.length === 0;
    const countParts = [
      `${newCount} new`,
      `${persistedCount} persisted`,
      `${resolvedCount} resolved`,
      ...(unscannedCount > 0 ? [`${unscannedCount} unscanned`] : []),
      ...(waivedCount > 0 ? [`${waivedCount} waived`] : []),
      ...(expiredWaiverCount > 0 ? [`${expiredWaiverCount} expired waiver(s)`] : []),
    ];
    return {
      valid,
      pairKind: 'a11y-report+baseline',
      primary,
      secondary,
      crossErrors,
      crossWarnings,
      summary: valid
        ? `Accessibility report matches baseline (${countParts.join(', ')}).`
        : `Accessibility report vs baseline check failed (${countParts.join(', ')}).`,
    };
  }

  return {
    valid: false,
    pairKind: 'unsupported',
    primary,
    secondary,
    crossErrors: [{ severity: 'error', path: '$', message: `Unsupported contract pair: ${primary.kind} + ${secondary.kind}.` }],
    crossWarnings,
    summary: 'Unsupported contract pair.',
  };
}
