export type ContractKind =
  | 'browser-error-log/v1'
  | 'browser-error-log/reference'
  | 'error-to-test/profile-1'
  | 'flow-qa/suite-1'
  | 'flow-qa/report-1'
  | 'flow-qa/journey-report-1'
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
  pairKind: 'suite+report' | 'errors+reference' | 'errors+profile' | 'unsupported';
  primary: ContractValidationResult;
  secondary: ContractValidationResult;
  crossErrors: ContractIssue[];
  crossWarnings: ContractIssue[];
  summary: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const BEL_EVENT_TYPES = new Set(['javascript', 'promise', 'react', 'network', 'http', 'console', 'resource', 'manual', 'custom']);
const SENSITIVE_KEY_RE = /^(?:password|token|authorization|cookie|secret|apiKey|creditCard|ssn)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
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
    return { ok: false, error: `Malformed JSON: ${err instanceof Error ? err.message : String(err)}` };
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
      message: 'Unrecognized @ihyeon contract. Expected schemaVersion 1 (events), error-to-test/profile-1, flow-qa/suite-1, flow-qa/report-1, flow-qa/journey-report-1, or { project, eventId } reference.',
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

  // flow-qa/journey-report-1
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
