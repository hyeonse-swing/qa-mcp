import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  validateContractJson,
  validateContractPairJson,
  type ContractValidationResult,
  type PairValidationResult,
} from './contracts.js';
import {
  loadOptionalPackage,
  resolveOptionalPackagePath,
  type OptionalToolLoaders,
} from './optional-tools.js';
import { malformedJsonMessage, sanitizeReport } from './privacy.js';
import { safeChildEnv, type WorkspaceSandbox } from './sandbox.js';

export interface ValidateContractInput {
  json?: string;
  filePath?: string;
  secondaryJson?: string;
  secondaryFilePath?: string;
}

export interface AnalyzeErrorsInput {
  inputPath?: string;
  inlineText?: string;
  profilePath?: string;
  outDir?: string;
  top?: number;
  minCount?: number;
  format?: 'auto' | 'json' | 'jsonl' | 'text';
}

export interface TraceErrorInput {
  analysisDir: string;
  eventId: string;
  project?: string;
  targetFingerprint?: string;
}

export interface RunFlowInput {
  suitePath: string;
  targetName?: string;
  caseIds?: string[];
  rerunFromRunDir?: string;
  dryRun?: boolean;
}

export interface CompareRunsInput {
  baselineRunDir: string;
  currentRunDir: string;
}

export interface RecordReplayInput {
  runDir: string;
  caseId: string;
  outPath: string;
  format?: 'mp4' | 'webm';
  lang?: 'en' | 'ko';
  dryRun?: boolean;
  allowRemote?: boolean;
  maskSelectors?: string[];
}

export interface MeasurePerfInput {
  baselinePath?: string;
  currentPath?: string;
  budgetPath?: string;
  failOnEnvMismatch?: boolean;
  url?: string;
  serveDir?: string;
  routePath?: string;
  runs?: number;
  warmup?: number;
  preset?: 'mobile' | 'desktop';
  outPath?: string;
}

export interface CheckBridgeTimelineInput {
  filePath?: string;
  json?: string;
  expectedChannels?: string[];
  maxLatencyMs?: number;
  failOnErrors?: boolean;
  failOnEvictions?: boolean;
}

export type A11yFailOnImpact = 'minor' | 'moderate' | 'serious' | 'critical';
export type A11yThemeMode = 'light' | 'dark';

export interface CheckA11yInput {
  baselinePath?: string;
  currentPath?: string;
  url?: string;
  serveDir?: string;
  routes?: string[];
  themes?: A11yThemeMode[];
  viewports?: string[];
  tags?: string[];
  failOn?: A11yFailOnImpact;
  failOnExpiredWaivers?: boolean;
  outPath?: string;
}

export interface BridgeTimelineErrorSummary {
  id: string;
  seq: number;
  timestamp: string;
  adapter: string;
  direction: string;
  channel: string;
  error?: string;
}

export interface BridgeTimelineViolation {
  code: 'SCHEMA_INVALID' | 'BRIDGE_ERROR' | 'MISSING_CHANNEL' | 'LATENCY_EXCEEDED' | 'TIMELINE_EVICTED';
  message: string;
  channel?: string;
  entryId?: string;
  actual?: number;
  limit?: number;
}

export interface BridgeTimelineCheckResult {
  passed: boolean;
  filePath?: string;
  schemaVersion: string;
  activeScenario: string | null;
  totalEntries: number;
  totalRecorded: number;
  evictedCount: number;
  byAdapter: Record<string, number>;
  byChannel: Record<string, number>;
  latency: {
    measuredCount: number;
    maxMs: number | null;
    avgMs: number | null;
  };
  errors: BridgeTimelineErrorSummary[];
  missingChannels: string[];
  violations: BridgeTimelineViolation[];
  warnings: string[];
}

export interface WorkspaceRunSummary {
  runId: string;
  runDir: string;
  suiteId: string;
  status: string;
  startedAt: string;
  passed: number;
  failed: number;
  total: number;
}

const MAX_READ_BYTES = 10 * 1024 * 1024;

async function readWorkspaceText(sandbox: WorkspaceSandbox, relPath: string): Promise<{ resolved: string; content: string }> {
  const resolved = await sandbox.resolveExisting(relPath);
  const info = await lstat(resolved);
  if (!info.isFile()) throw new Error(`Expected a regular file: ${relPath}`);
  if (info.size > MAX_READ_BYTES) throw new Error(`File exceeds 10 MiB limit: ${relPath}`);
  const content = await readFile(resolved, 'utf8');
  return { resolved, content };
}

export async function handleValidateContract(
  sandbox: WorkspaceSandbox,
  input: ValidateContractInput,
): Promise<ContractValidationResult | PairValidationResult> {
  let primaryRaw = input.json;
  if (!primaryRaw && input.filePath) {
    primaryRaw = (await readWorkspaceText(sandbox, input.filePath)).content;
  }
  if (!primaryRaw) {
    throw new Error('Provide either "json" or "filePath" inside the workspace.');
  }

  let secondaryRaw = input.secondaryJson;
  if (!secondaryRaw && input.secondaryFilePath) {
    secondaryRaw = (await readWorkspaceText(sandbox, input.secondaryFilePath)).content;
  }

  if (secondaryRaw !== undefined) {
    return validateContractPairJson(primaryRaw, secondaryRaw);
  }
  return validateContractJson(primaryRaw);
}

export async function handleAnalyzeErrors(
  sandbox: WorkspaceSandbox,
  input: AnalyzeErrorsInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  let rawContent = input.inlineText;
  let sourcePath: string | undefined;
  if (!rawContent && input.inputPath) {
    const file = await readWorkspaceText(sandbox, input.inputPath);
    rawContent = file.content;
    sourcePath = sandbox.toRelative(file.resolved);
  }
  if (!rawContent) {
    throw new Error('Provide either "inputPath" or "inlineText" to analyze.');
  }
  if (Buffer.byteLength(rawContent, 'utf8') > MAX_READ_BYTES) {
    throw new Error('Inline input exceeds 10 MiB limit.');
  }

  let profileContent: string | undefined;
  if (input.profilePath) {
    profileContent = (await readWorkspaceText(sandbox, input.profilePath)).content;
  }

  const ett = loaders.loadErrorToTest
    ? await loaders.loadErrorToTest(sandbox.root)
    : await loadOptionalPackage('@ihyeon/error-to-test', sandbox.root, searchDirs);

  const analyzeErrors = ett.analyzeErrors as (
    content: string,
    options?: Record<string, unknown>,
  ) => Record<string, unknown>;
  if (typeof analyzeErrors !== 'function') {
    throw new Error('@ihyeon/error-to-test does not export analyzeErrors().');
  }

  const analysis = analyzeErrors(rawContent, {
    ...(profileContent !== undefined ? { profile: profileContent } : {}),
    ...(input.top !== undefined ? { top: input.top } : {}),
    ...(input.minCount !== undefined ? { minCount: input.minCount } : {}),
    ...(input.format && input.format !== 'auto' ? { format: input.format } : {}),
  });

  let savedOutDir: string | undefined;
  if (input.outDir) {
    const writeBundle = ett.writeBundle as ((dir: string, bundle: unknown) => Promise<void>) | undefined;
    if (typeof writeBundle !== 'function') {
      throw new Error('@ihyeon/error-to-test does not export writeBundle().');
    }
    const targetDir = await sandbox.resolveOutput(input.outDir);
    await writeBundle(targetDir, analysis);
    savedOutDir = sandbox.toRelative(targetDir);
  }

  const groups = Array.isArray(analysis.groups) ? analysis.groups as Record<string, unknown>[] : [];
  const candidates = Array.isArray(analysis.candidates) ? analysis.candidates as Record<string, unknown>[] : [];
  const warnings = Array.isArray(analysis.warnings) ? analysis.warnings : [];

  return {
    schemaVersion: analysis.schemaVersion,
    ...(sourcePath ? { sourcePath } : {}),
    ...(savedOutDir ? { outDir: savedOutDir } : {}),
    coverage: analysis.coverage,
    groupCount: groups.length,
    candidateCount: candidates.length,
    groups: groups.slice(0, 25).map(g => ({
      id: g.id,
      project: g.project,
      type: g.type,
      count: g.count,
      message: g.message,
      sampleEventIds: Array.isArray(g.eventIds) ? (g.eventIds as string[]).slice(0, 5) : [],
    })),
    candidates: candidates.slice(0, 25).map(c => ({
      id: c.id,
      groupId: c.groupId,
      title: c.title,
      state: c.state,
      questions: c.questions,
    })),
    warnings,
    reviewNotice: 'Draft candidates require human review before execution; qa-mcp never bypasses the review gate.',
  };
}

export async function handleTraceError(
  sandbox: WorkspaceSandbox,
  input: TraceErrorInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const analysisDir = await sandbox.resolveExisting(input.analysisDir);
  const ett = loaders.loadErrorToTest
    ? await loaders.loadErrorToTest(sandbox.root)
    : await loadOptionalPackage('@ihyeon/error-to-test', sandbox.root, searchDirs);

  const readEventTrace = ett.readEventTrace as (
    dir: string,
    eventId: string,
    options?: { project?: string; targetFingerprint?: string },
  ) => Promise<Record<string, unknown>>;
  if (typeof readEventTrace !== 'function') {
    throw new Error('@ihyeon/error-to-test does not export readEventTrace().');
  }

  const trace = await readEventTrace(analysisDir, input.eventId, {
    ...(input.project !== undefined ? { project: input.project } : {}),
    ...(input.targetFingerprint !== undefined ? { targetFingerprint: input.targetFingerprint } : {}),
  });
  return {
    ...trace,
    analysisDir: sandbox.toRelative(analysisDir),
  };
}

export async function handleRunFlow(
  sandbox: WorkspaceSandbox,
  input: RunFlowInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const suiteAbs = await sandbox.resolveExisting(input.suitePath);
  const flowQa = loaders.loadFlowQa
    ? await loaders.loadFlowQa(sandbox.root)
    : await loadOptionalPackage('@ihyeon/flow-qa', sandbox.root, searchDirs);

  const validateSuite = flowQa.validateSuite as (s: unknown) => { ok: boolean; suite?: Record<string, unknown>; issues?: unknown[] };
  const readConfig = flowQa.readConfig as (ws: string) => Promise<Record<string, unknown>>;
  const runSuite = flowQa.runSuite as (opts: Record<string, unknown>) => Promise<{ runDir: string; report: Record<string, unknown> }>;

  const suiteFile = await readWorkspaceText(sandbox, input.suitePath);
  let rawSuite: unknown;
  try {
    rawSuite = JSON.parse(suiteFile.content.replace(/^\uFEFF/, ''));
  } catch (error) {
    return {
      ok: false,
      stage: 'parse',
      suitePath: sandbox.toRelative(suiteAbs),
      error: malformedJsonMessage(error, 'Invalid JSON in suite file'),
    };
  }
  const validation = validateSuite(rawSuite);
  if (!validation.ok || !validation.suite) {
    return {
      ok: false,
      stage: 'validate',
      suitePath: sandbox.toRelative(suiteAbs),
      issues: validation.issues ?? [],
    };
  }

  let caseIds: readonly string[] | undefined = input.caseIds;
  let parentRunId: string | undefined;
  let targetName: string | undefined = input.targetName;

  const config = typeof readConfig === 'function' ? await readConfig(sandbox.root) : undefined;

  if (input.rerunFromRunDir) {
    const parentDir = await sandbox.resolveExisting(input.rerunFromRunDir);
    const readSavedReport = flowQa.readSavedReport as (p: string) => Promise<Record<string, unknown>>;
    const prepareRerunSelection = flowQa.prepareRerunSelection as (
      previous: Record<string, unknown>,
      suite: Record<string, unknown>,
      settings: Record<string, unknown>,
    ) => { caseIds: string[]; targetName: string; targetFingerprint: string; targetMatches: boolean };
    const parentReport = await readSavedReport(parentDir);
    parentRunId = typeof parentReport.runId === 'string' ? parentReport.runId : undefined;

    if (typeof prepareRerunSelection === 'function' && config) {
      const prepared = prepareRerunSelection(parentReport, validation.suite, config);
      if (input.targetName && input.targetName !== prepared.targetName) {
        return {
          ok: false,
          stage: 'rerun-prepare',
          reason: `Requested target "${input.targetName}" does not match original run target "${prepared.targetName}".`,
          expectedTargetName: prepared.targetName,
        };
      }
      if (!prepared.targetMatches) {
        return {
          ok: false,
          stage: 'rerun-prepare',
          reason: `Target "${prepared.targetName}" changed since the original run (${prepared.targetFingerprint}).`,
          targetName: prepared.targetName,
          targetFingerprint: prepared.targetFingerprint,
        };
      }
      targetName = prepared.targetName;
      caseIds = prepared.caseIds;
    } else {
      const failed = (Array.isArray(parentReport.cases) ? parentReport.cases as Record<string, unknown>[] : [])
        .filter(c => c.status === 'failed' || c.status === 'error')
        .map(c => String(c.id));
      caseIds = failed;
      const reportTarget = parentReport.target as Record<string, unknown> | undefined;
      if (!targetName && reportTarget && typeof reportTarget.name === 'string') {
        targetName = reportTarget.name;
      }
    }

    if (!caseIds || caseIds.length === 0) {
      return {
        ok: true,
        skipped: true,
        reason: 'No failed or errored cases to rerun.',
        suiteId: validation.suite.id,
        suitePath: sandbox.toRelative(suiteAbs),
        ...(targetName ? { targetName } : {}),
        ...(parentRunId ? { parentRunId } : {}),
      };
    }
  }

  if (!targetName) {
    throw new Error('Provide "targetName" (or "rerunFromRunDir" with a saved target).');
  }

  if (input.dryRun) {
    return {
      ok: true,
      dryRun: true,
      suiteId: validation.suite.id,
      suitePath: sandbox.toRelative(suiteAbs),
      targetName,
      ...(caseIds ? { selectedCaseIds: [...caseIds] } : {}),
      ...(parentRunId ? { parentRunId } : {}),
    };
  }

  if (!config) {
    throw new Error('@ihyeon/flow-qa does not export readConfig().');
  }
  const result = await runSuite({
    workspace: sandbox.root,
    suite: validation.suite,
    config,
    targetName,
    ...(caseIds ? { caseIds } : {}),
    ...(parentRunId ? { parentRunId } : {}),
  });

  const report = result.report;
  const cases = Array.isArray(report.cases) ? report.cases as Record<string, unknown>[] : [];
  return {
    ok: report.status === 'passed',
    runId: report.runId,
    runDir: sandbox.toRelative(result.runDir),
    suiteId: report.suiteId,
    suiteHash: report.suiteHash,
    status: report.status,
    ...(parentRunId ? { parentRunId } : {}),
    cases: cases.map(c => ({
      id: c.id,
      title: c.title,
      status: c.status,
      ...(c.reason ? { reason: c.reason } : {}),
    })),
  };
}

export async function handleCompareRuns(
  sandbox: WorkspaceSandbox,
  input: CompareRunsInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const baselineAbs = await sandbox.resolveExisting(input.baselineRunDir);
  const currentAbs = await sandbox.resolveExisting(input.currentRunDir);

  const flowQa = loaders.loadFlowQa
    ? await loaders.loadFlowQa(sandbox.root)
    : await loadOptionalPackage('@ihyeon/flow-qa', sandbox.root, searchDirs);

  const readSavedReport = flowQa.readSavedReport as (p: string) => Promise<Record<string, unknown>>;
  const compareReports = flowQa.compareReports as (a: Record<string, unknown>, b: Record<string, unknown>) => Record<string, unknown>;

  const baseline = await readSavedReport(baselineAbs);
  const current = await readSavedReport(currentAbs);
  const comparison = compareReports(baseline, current);

  return {
    ...comparison,
    baselineRunDir: sandbox.toRelative(baselineAbs),
    currentRunDir: sandbox.toRelative(currentAbs),
  };
}

export async function handleRecordReplay(
  sandbox: WorkspaceSandbox,
  input: RecordReplayInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const runDirAbs = await sandbox.resolveExisting(input.runDir);
  const outPathAbs = await sandbox.resolveOutput(input.outPath);
  if (!input.dryRun) {
    await mkdir(path.dirname(outPathAbs), { recursive: true });
  }

  // Earlier releases ignore the remote-site and mask options. Fail before starting a browser.
  if (!loaders.loadDemoVideo && !input.dryRun) {
    const resolved = resolveOptionalPackagePath('@ihyeon/demo-video', sandbox.root, searchDirs);
    const version = resolved?.version?.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!version || !(Number(version[1]) > 0 || Number(version[2]) > 5
      || (Number(version[2]) === 5 && Number(version[3]) >= 2))) {
      throw new Error('Recording requires @ihyeon/demo-video >=0.5.2 for protected replay. Install it in the workspace.');
    }
  }
  const demoVideo = loaders.loadDemoVideo
    ? await loaders.loadDemoVideo(sandbox.root)
    : await loadOptionalPackage('@ihyeon/demo-video', sandbox.root, searchDirs);

  const replayFlowQa = demoVideo.replayFlowQa as (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
  if (typeof replayFlowQa !== 'function') {
    throw new Error('@ihyeon/demo-video does not export replayFlowQa().');
  }

  const res = await replayFlowQa({
    runDir: runDirAbs,
    caseId: input.caseId,
    outPath: outPathAbs,
    format: input.format ?? 'mp4',
    lang: input.lang ?? 'en',
    dryRun: input.dryRun ?? false,
    allowRemote: input.allowRemote === true && process.env.QA_MCP_ALLOW_REMOTE_REPLAY === '1',
    ...(input.maskSelectors ? { maskSelectors: input.maskSelectors } : {}),
    cwd: sandbox.root,
    env: safeChildEnv(),
  });

  return {
    ...res,
    runDir: sandbox.toRelative(runDirAbs),
    outPath: sandbox.toRelative(outPathAbs),
  };
}

export async function handleMeasurePerf(
  sandbox: WorkspaceSandbox,
  input: MeasurePerfInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const hasCompareInputs = input.baselinePath !== undefined || input.currentPath !== undefined;
  const hasMeasureInputs = input.url !== undefined || input.serveDir !== undefined;

  if (hasCompareInputs && hasMeasureInputs) {
    throw new Error('Specify either compare mode (baselinePath + currentPath) or measure mode (url / serveDir), not both.');
  }
  if (!hasCompareInputs && !hasMeasureInputs) {
    throw new Error('Provide either "baselinePath" + "currentPath" (compare mode) or "url" / "serveDir" (measure mode).');
  }

  if (hasCompareInputs) {
    if (!input.baselinePath || !input.currentPath) {
      throw new Error('Compare mode requires both "baselinePath" and "currentPath".');
    }

    const baselineFile = await readWorkspaceText(sandbox, input.baselinePath);
    const currentFile = await readWorkspaceText(sandbox, input.currentPath);
    const budgetFile = input.budgetPath ? await readWorkspaceText(sandbox, input.budgetPath) : undefined;
    const outPathAbs = input.outPath ? await sandbox.resolveOutput(input.outPath) : undefined;

    if (outPathAbs) {
      const ext = path.extname(outPathAbs).toLowerCase();
      if (!['.json', '.md', '.markdown', '.html', '.htm'].includes(ext)) {
        throw new Error(`Unsupported compare outPath extension "${ext || '(none)'}". Expected .json, .md, or .html.`);
      }
    }

    const perfMedian = loaders.loadPerfMedian
      ? await loaders.loadPerfMedian(sandbox.root)
      : await loadOptionalPackage('@ihyeon/perf-median', sandbox.root, searchDirs);

    const parseReportJson = perfMedian.parseReportJson as ((raw: string) => Record<string, unknown>) | undefined;
    const parseBudgetJson = perfMedian.parseBudgetJson as ((raw: string) => Record<string, unknown>) | undefined;
    const compareMeasurements = perfMedian.compareMeasurements as (
      (baseline: Record<string, unknown>, current: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>
    ) | undefined;

    if (typeof parseReportJson !== 'function' || typeof compareMeasurements !== 'function') {
      throw new Error('@ihyeon/perf-median does not export parseReportJson() and compareMeasurements().');
    }

    const baseline = parseReportJson(baselineFile.content);
    const current = parseReportJson(currentFile.content);
    let budget: Record<string, unknown> | undefined;
    if (budgetFile) {
      if (typeof parseBudgetJson !== 'function') {
        throw new Error('@ihyeon/perf-median does not export parseBudgetJson().');
      }
      budget = parseBudgetJson(budgetFile.content);
    }

    const comparison = compareMeasurements(baseline, current, {
      ...(budget ? { budget } : {}),
      ...(input.failOnEnvMismatch !== undefined ? { failOnEnvMismatch: input.failOnEnvMismatch } : {}),
    });

    let savedOutPath: string | undefined;
    if (outPathAbs) {
      const ext = path.extname(outPathAbs).toLowerCase();
      const output = sanitizeReport(comparison);
      let rendered: string;
      if (ext === '.md' || ext === '.markdown') {
        const renderMarkdownReport = perfMedian.renderMarkdownReport as ((c: Record<string, unknown>) => string) | undefined;
        if (typeof renderMarkdownReport !== 'function') {
          throw new Error('@ihyeon/perf-median does not export renderMarkdownReport().');
        }
        rendered = renderMarkdownReport(output);
      } else if (ext === '.html' || ext === '.htm') {
        const renderHtmlReport = perfMedian.renderHtmlReport as ((c: Record<string, unknown>) => string) | undefined;
        if (typeof renderHtmlReport !== 'function') {
          throw new Error('@ihyeon/perf-median does not export renderHtmlReport().');
        }
        rendered = renderHtmlReport(output);
      } else {
        rendered = `${JSON.stringify(output, null, 2)}\n`;
      }
      await mkdir(path.dirname(outPathAbs), { recursive: true });
      await writeFile(outPathAbs, rendered, { encoding: 'utf8', mode: 0o600 });
      savedOutPath = sandbox.toRelative(outPathAbs);
    }

    return {
      mode: 'compare',
      schemaVersion: comparison.schemaVersion,
      passed: comparison.passed,
      environmentMatch: comparison.environmentMatch,
      environmentWarnings: comparison.environmentWarnings,
      baselinePath: sandbox.toRelative(baselineFile.resolved),
      currentPath: sandbox.toRelative(currentFile.resolved),
      ...(budgetFile ? { budgetPath: sandbox.toRelative(budgetFile.resolved) } : {}),
      ...(savedOutPath ? { outPath: savedOutPath } : {}),
      baseline: comparison.baseline,
      current: comparison.current,
      scores: comparison.scores,
      vitals: comparison.vitals,
      transfer: comparison.transfer,
      budgetViolations: comparison.budgetViolations,
    };
  }

  // Measure mode
  let serveDirAbs: string | undefined;
  if (input.serveDir) {
    serveDirAbs = await sandbox.resolveExisting(input.serveDir);
    const dirInfo = await lstat(serveDirAbs);
    if (!dirInfo.isDirectory()) {
      throw new Error(`Expected a directory for serveDir: ${input.serveDir}`);
    }
  }
  if (input.url) {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      throw new Error('Invalid URL. Provide a valid HTTP or HTTPS URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL protocol "${parsed.protocol}". Expected http: or https:.`);
    }
  }
  const outPathAbs = input.outPath ? await sandbox.resolveOutput(input.outPath) : undefined;

  const perfMedian = loaders.loadPerfMedian
    ? await loaders.loadPerfMedian(sandbox.root)
    : await loadOptionalPackage('@ihyeon/perf-median', sandbox.root, searchDirs);

  const measureUrl = perfMedian.measureUrl as ((opts: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined;
  if (typeof measureUrl !== 'function') {
    throw new Error('@ihyeon/perf-median does not export measureUrl().');
  }

  const report = await measureUrl({
    ...(input.url ? { url: input.url } : {}),
    ...(serveDirAbs ? { serveDir: serveDirAbs } : {}),
    ...(input.routePath ? { routePath: input.routePath } : {}),
    ...(input.runs !== undefined ? { runs: input.runs } : {}),
    ...(input.warmup !== undefined ? { warmup: input.warmup } : {}),
    ...(input.preset ? { preset: input.preset } : {}),
  });

  let savedOutPath: string | undefined;
  if (outPathAbs) {
    await mkdir(path.dirname(outPathAbs), { recursive: true });
    await writeFile(outPathAbs, `${JSON.stringify(sanitizeReport(report), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    savedOutPath = sandbox.toRelative(outPathAbs);
  }

  return {
    mode: 'measure',
    schemaVersion: report.schemaVersion,
    url: report.url,
    path: report.path,
    preset: report.preset,
    runsRequested: report.runsRequested,
    warmupRuns: report.warmupRuns,
    measuredAt: report.measuredAt,
    environment: report.environment,
    summary: report.summary,
    ...(serveDirAbs ? { serveDir: sandbox.toRelative(serveDirAbs) } : {}),
    ...(savedOutPath ? { outPath: savedOutPath } : {}),
  };
}

export async function handleCheckBridgeTimeline(
  sandbox: WorkspaceSandbox,
  input: CheckBridgeTimelineInput,
): Promise<BridgeTimelineCheckResult> {
  let rawJson = input.json;
  let sourcePath: string | undefined;
  if (!rawJson && input.filePath) {
    const file = await readWorkspaceText(sandbox, input.filePath);
    rawJson = file.content;
    sourcePath = sandbox.toRelative(file.resolved);
  }
  if (!rawJson) {
    throw new Error('Provide either "json" or "filePath" inside the workspace.');
  }

  const expectedChannels = Array.from(new Set(input.expectedChannels ?? []));
  const validation = validateContractJson(rawJson);

  if (validation.kind !== 'webview-bridge-mock/timeline-1' || !validation.valid) {
    const schemaViolations: BridgeTimelineViolation[] =
      validation.kind !== 'webview-bridge-mock/timeline-1'
        ? [
            {
              code: 'SCHEMA_INVALID',
              message: `Expected "webview-bridge-mock/timeline-1" contract, received "${validation.kind}".`,
            },
          ]
        : validation.errors.map(err => ({
            code: 'SCHEMA_INVALID' as const,
            message: `${err.path}: ${err.message}`,
          }));

    return {
      passed: false,
      ...(sourcePath ? { filePath: sourcePath } : {}),
      schemaVersion: validation.kind,
      activeScenario: null,
      totalEntries: 0,
      totalRecorded: 0,
      evictedCount: 0,
      byAdapter: {},
      byChannel: {},
      latency: { measuredCount: 0, maxMs: null, avgMs: null },
      errors: [],
      missingChannels: expectedChannels,
      violations: schemaViolations,
      warnings: validation.warnings.map(w => `${w.path}: ${w.message}`),
    };
  }

  const doc = JSON.parse(rawJson.replace(/^\uFEFF/, '')) as Record<string, unknown>;
  const entries = (Array.isArray(doc.entries) ? doc.entries : []) as Array<Record<string, unknown>>;
  const evictedCount = typeof doc.evictedCount === 'number' ? doc.evictedCount : 0;
  const totalRecorded = typeof doc.totalRecorded === 'number' ? doc.totalRecorded : entries.length;
  const failOnErrors = input.failOnErrors ?? true;
  const failOnEvictions = input.failOnEvictions ?? false;

  const byAdapter: Record<string, number> = {};
  const byChannel: Record<string, number> = {};
  const errors: BridgeTimelineErrorSummary[] = [];
  const violations: BridgeTimelineViolation[] = [];
  const warnings: string[] = validation.warnings.map(w => `${w.path}: ${w.message}`);

  let measuredCount = 0;
  let latencySum = 0;
  let maxObservedMs: number | null = null;

  for (const entry of entries) {
    const adapter = String(entry.adapter);
    const channel = String(entry.channel);
    byAdapter[adapter] = (byAdapter[adapter] ?? 0) + 1;
    byChannel[channel] = (byChannel[channel] ?? 0) + 1;

    if (typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs)) {
      measuredCount++;
      latencySum += entry.durationMs;
      if (maxObservedMs === null || entry.durationMs > maxObservedMs) {
        maxObservedMs = entry.durationMs;
      }
      if (input.maxLatencyMs !== undefined && entry.durationMs > input.maxLatencyMs) {
        violations.push({
          code: 'LATENCY_EXCEEDED',
          entryId: String(entry.id),
          channel,
          actual: entry.durationMs,
          limit: input.maxLatencyMs,
          message: `Entry "${String(entry.id)}" on channel "${channel}" took ${entry.durationMs} ms (limit ${input.maxLatencyMs} ms).`,
        });
      }
    }

    if (entry.status === 'error') {
      const errSummary: BridgeTimelineErrorSummary = {
        id: String(entry.id),
        seq: Number(entry.seq),
        timestamp: String(entry.timestamp),
        adapter,
        direction: String(entry.direction),
        channel,
        ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
      };
      errors.push(errSummary);
      if (failOnErrors) {
        violations.push({
          code: 'BRIDGE_ERROR',
          entryId: errSummary.id,
          channel,
          message: `Bridge error on channel "${channel}" (${errSummary.id}): ${errSummary.error ?? 'status=error'}.`,
        });
      }
    }
  }

  const missingChannels = expectedChannels.filter(ch => !Object.prototype.hasOwnProperty.call(byChannel, ch));
  for (const channel of missingChannels) {
    violations.push({
      code: 'MISSING_CHANNEL',
      channel,
      message: `Expected bridge channel "${channel}" was not observed in timeline.`,
    });
  }

  if (evictedCount > 0 && failOnEvictions) {
    violations.push({
      code: 'TIMELINE_EVICTED',
      actual: evictedCount,
      limit: 0,
      message: `Timeline evicted ${evictedCount} entry/entries (failOnEvictions=true).`,
    });
  }

  const avgMs = measuredCount > 0 ? Math.round((latencySum / measuredCount) * 100) / 100 : null;

  return {
    passed: violations.length === 0,
    ...(sourcePath ? { filePath: sourcePath } : {}),
    schemaVersion: 'webview-bridge-mock/timeline-1',
    activeScenario: typeof doc.activeScenario === 'string' ? doc.activeScenario : null,
    totalEntries: entries.length,
    totalRecorded,
    evictedCount,
    byAdapter,
    byChannel,
    latency: {
      measuredCount,
      maxMs: maxObservedMs,
      avgMs,
    },
    errors,
    missingChannels,
    violations,
    warnings,
  };
}

function parseFallbackViewportSpecs(raw: readonly string[]): Array<{ name: string; width: number; height: number }> {
  const presets: Record<string, { width: number; height: number }> = {
    desktop: { width: 1280, height: 800 },
    mobile: { width: 390, height: 844 },
  };
  const seen = new Set<string>();
  const specs: Array<{ name: string; width: number; height: number }> = [];
  for (const item of raw) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let spec: { name: string; width: number; height: number };
    if (lower === 'desktop' || lower === 'mobile') {
      spec = { name: lower, ...presets[lower] };
    } else {
      const named = /^([a-z0-9_-]+)=(\d+)x(\d+)$/i.exec(trimmed);
      const dims = /^(\d+)x(\d+)$/i.exec(trimmed);
      if (named) {
        spec = { name: named[1].toLowerCase(), width: Number.parseInt(named[2], 10), height: Number.parseInt(named[3], 10) };
      } else if (dims) {
        const width = Number.parseInt(dims[1], 10);
        const height = Number.parseInt(dims[2], 10);
        spec = { name: `${width}x${height}`, width, height };
      } else {
        throw new Error(`Invalid viewport "${trimmed}". Expected desktop, mobile, WxH (e.g. 1440x900), or name=WxH.`);
      }
      if (spec.width < 100 || spec.width > 8192 || spec.height < 100 || spec.height > 8192) {
        throw new Error(`Viewport "${trimmed}" dimensions must be between 100 and 8192 pixels.`);
      }
    }
    if (!seen.has(spec.name)) {
      seen.add(spec.name);
      specs.push(spec);
    }
  }
  return specs;
}

export async function handleCheckA11y(
  sandbox: WorkspaceSandbox,
  input: CheckA11yInput,
  loaders: OptionalToolLoaders = {},
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const hasCurrentPath = input.currentPath !== undefined;
  const hasScanInputs = input.url !== undefined || input.serveDir !== undefined;

  if (hasCurrentPath && hasScanInputs) {
    throw new Error('Specify either compare mode (baselinePath + currentPath) or scan mode (url / serveDir), not both.');
  }
  if (!hasCurrentPath && !hasScanInputs) {
    if (input.baselinePath !== undefined) {
      throw new Error('Compare mode requires both "baselinePath" and "currentPath" (or provide "url" / "serveDir" for scan mode).');
    }
    throw new Error('Provide either "baselinePath" + "currentPath" (compare mode) or "url" / "serveDir" (scan mode).');
  }

  if (hasCurrentPath) {
    if (!input.baselinePath || !input.currentPath) {
      throw new Error('Compare mode requires both "baselinePath" and "currentPath".');
    }

    const baselineFile = await readWorkspaceText(sandbox, input.baselinePath);
    const currentFile = await readWorkspaceText(sandbox, input.currentPath);
    const outPathAbs = input.outPath ? await sandbox.resolveOutput(input.outPath) : undefined;

    if (outPathAbs) {
      const ext = path.extname(outPathAbs).toLowerCase();
      if (!['.json', '.md', '.markdown', '.html', '.htm'].includes(ext)) {
        throw new Error(`Unsupported compare outPath extension "${ext || '(none)'}". Expected .json, .md, or .html.`);
      }
    }

    const a11yGate = loaders.loadA11yGate
      ? await loaders.loadA11yGate(sandbox.root)
      : await loadOptionalPackage('@ihyeon/a11y-gate', sandbox.root, searchDirs);

    const parseBaselineJson = a11yGate.parseBaselineJson as ((raw: string) => Record<string, unknown>) | undefined;
    const parseReportJson = a11yGate.parseReportJson as ((raw: string) => Record<string, unknown>) | undefined;
    const compareReports = a11yGate.compareReports as (
      (baseline: Record<string, unknown> | null, current: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>
    ) | undefined;

    if (typeof parseBaselineJson !== 'function' || typeof parseReportJson !== 'function' || typeof compareReports !== 'function') {
      throw new Error('@ihyeon/a11y-gate does not export parseBaselineJson(), parseReportJson(), and compareReports().');
    }

    const baseline = parseBaselineJson(baselineFile.content);
    const current = parseReportJson(currentFile.content);
    const comparison = compareReports(baseline, current, {
      ...(input.failOn !== undefined ? { failOn: input.failOn } : {}),
      ...(input.failOnExpiredWaivers !== undefined ? { failOnExpiredWaivers: input.failOnExpiredWaivers } : {}),
    });

    let savedOutPath: string | undefined;
    if (outPathAbs) {
      const ext = path.extname(outPathAbs).toLowerCase();
      const output = sanitizeReport(comparison);
      let rendered: string;
      if (ext === '.md' || ext === '.markdown') {
        const renderMarkdownReport = a11yGate.renderMarkdownReport as ((c: Record<string, unknown>) => string) | undefined;
        if (typeof renderMarkdownReport !== 'function') {
          throw new Error('@ihyeon/a11y-gate does not export renderMarkdownReport().');
        }
        rendered = renderMarkdownReport(output);
      } else if (ext === '.html' || ext === '.htm') {
        const renderHtmlReport = a11yGate.renderHtmlReport as ((c: Record<string, unknown>) => string) | undefined;
        if (typeof renderHtmlReport !== 'function') {
          throw new Error('@ihyeon/a11y-gate does not export renderHtmlReport().');
        }
        rendered = renderHtmlReport(output);
      } else {
        rendered = `${JSON.stringify(output, null, 2)}\n`;
      }
      await mkdir(path.dirname(outPathAbs), { recursive: true });
      await writeFile(outPathAbs, rendered, { encoding: 'utf8', mode: 0o600 });
      savedOutPath = sandbox.toRelative(outPathAbs);
    }

    return {
      mode: 'compare',
      schemaVersion: comparison.schemaVersion,
      passed: comparison.passed,
      failOn: comparison.failOn,
      failOnExpiredWaivers: comparison.failOnExpiredWaivers,
      hasBaseline: comparison.hasBaseline,
      baselinePath: sandbox.toRelative(baselineFile.resolved),
      currentPath: sandbox.toRelative(currentFile.resolved),
      ...(savedOutPath ? { outPath: savedOutPath } : {}),
      origin: comparison.origin,
      routes: comparison.routes,
      themes: comparison.themes,
      viewports: comparison.viewports,
      tags: comparison.tags,
      summary: comparison.summary,
      newViolations: comparison.newViolations,
      resolvedViolations: comparison.resolvedViolations,
      ...(Array.isArray(comparison.unscannedViolations) ? { unscannedViolations: comparison.unscannedViolations } : {}),
      persistedViolations: comparison.persistedViolations,
      waivedViolations: comparison.waivedViolations,
      expiredWaivers: comparison.expiredWaivers,
    };
  }

  // Scan mode
  if (input.url && input.serveDir) {
    throw new Error('Specify either "url" or "serveDir" for scan mode, not both.');
  }

  let serveDirAbs: string | undefined;
  if (input.serveDir) {
    serveDirAbs = await sandbox.resolveExisting(input.serveDir);
    const dirInfo = await lstat(serveDirAbs);
    if (!dirInfo.isDirectory()) {
      throw new Error(`Expected a directory for serveDir: ${input.serveDir}`);
    }
  }
  if (input.url) {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      throw new Error('Invalid URL. Provide a valid HTTP or HTTPS URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL protocol "${parsed.protocol}". Expected http: or https:.`);
    }
  }

  const baselineFile = input.baselinePath ? await readWorkspaceText(sandbox, input.baselinePath) : undefined;
  const outPathAbs = input.outPath ? await sandbox.resolveOutput(input.outPath) : undefined;
  if (outPathAbs) {
    const ext = path.extname(outPathAbs).toLowerCase();
    if (!['.json', '.md', '.markdown', '.html', '.htm'].includes(ext)) {
      throw new Error(`Unsupported scan outPath extension "${ext || '(none)'}". Expected .json, .md, or .html.`);
    }
  }

  const a11yGate = loaders.loadA11yGate
    ? await loaders.loadA11yGate(sandbox.root)
    : await loadOptionalPackage('@ihyeon/a11y-gate', sandbox.root, searchDirs);

  const auditUrl = a11yGate.auditUrl as ((opts: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined;
  if (typeof auditUrl !== 'function') {
    throw new Error('@ihyeon/a11y-gate does not export auditUrl().');
  }

  let viewportSpecs: Array<{ name: string; width: number; height: number }> | undefined;
  if (input.viewports && input.viewports.length > 0) {
    const parseViewportSpecs = a11yGate.parseViewportSpecs as
      | ((raw: string | readonly string[]) => Array<{ name: string; width: number; height: number }>)
      | undefined;
    viewportSpecs =
      typeof parseViewportSpecs === 'function'
        ? parseViewportSpecs(input.viewports)
        : parseFallbackViewportSpecs(input.viewports);
  }

  const report = await auditUrl({
    ...(input.url ? { url: input.url } : {}),
    ...(serveDirAbs ? { serveDir: serveDirAbs } : {}),
    ...(input.routes && input.routes.length > 0 ? { routes: input.routes } : {}),
    ...(input.themes && input.themes.length > 0 ? { themes: input.themes } : {}),
    ...(viewportSpecs ? { viewports: viewportSpecs } : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
  });

  const compareReports = a11yGate.compareReports as
    | ((baseline: Record<string, unknown> | null, current: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>)
    | undefined;
  let comparison: Record<string, unknown> | undefined;

  if (baselineFile) {
    const parseBaselineJson = a11yGate.parseBaselineJson as ((raw: string) => Record<string, unknown>) | undefined;
    if (typeof parseBaselineJson !== 'function' || typeof compareReports !== 'function') {
      throw new Error('@ihyeon/a11y-gate does not export parseBaselineJson() and compareReports().');
    }
    const baseline = parseBaselineJson(baselineFile.content);
    comparison = compareReports(baseline, report, {
      ...(input.failOn !== undefined ? { failOn: input.failOn } : {}),
      ...(input.failOnExpiredWaivers !== undefined ? { failOnExpiredWaivers: input.failOnExpiredWaivers } : {}),
    });
  } else if (typeof compareReports === 'function') {
    comparison = compareReports(null, report, {
      ...(input.failOn !== undefined ? { failOn: input.failOn } : {}),
      ...(input.failOnExpiredWaivers !== undefined ? { failOnExpiredWaivers: input.failOnExpiredWaivers } : {}),
    });
  }

  let savedOutPath: string | undefined;
  if (outPathAbs) {
    const ext = path.extname(outPathAbs).toLowerCase();
    const output = sanitizeReport(ext === '.json' ? report : comparison ?? report);
    let rendered: string;
    if (ext === '.md' || ext === '.markdown') {
      const renderMarkdownReport = a11yGate.renderMarkdownReport as ((c: Record<string, unknown>) => string) | undefined;
      if (typeof renderMarkdownReport !== 'function') {
        throw new Error('@ihyeon/a11y-gate does not export renderMarkdownReport().');
      }
      rendered = renderMarkdownReport(output);
    } else if (ext === '.html' || ext === '.htm') {
      const renderHtmlReport = a11yGate.renderHtmlReport as ((c: Record<string, unknown>) => string) | undefined;
      if (typeof renderHtmlReport !== 'function') {
        throw new Error('@ihyeon/a11y-gate does not export renderHtmlReport().');
      }
      rendered = renderHtmlReport(output);
    } else {
      rendered = `${JSON.stringify(output, null, 2)}\n`;
    }
    await mkdir(path.dirname(outPathAbs), { recursive: true });
    await writeFile(outPathAbs, rendered, { encoding: 'utf8', mode: 0o600 });
    savedOutPath = sandbox.toRelative(outPathAbs);
  }

  return {
    mode: 'scan',
    schemaVersion: report.schemaVersion,
    ...(comparison ? { passed: comparison.passed } : {}),
    origin: report.origin,
    routes: report.routes,
    themes: report.themes,
    viewports: report.viewports,
    tags: report.tags,
    generatedAt: report.generatedAt,
    axeVersion: report.axeVersion,
    ...(report.browserVersion ? { browserVersion: report.browserVersion } : {}),
    ...(serveDirAbs ? { serveDir: sandbox.toRelative(serveDirAbs) } : {}),
    ...(baselineFile ? { baselinePath: sandbox.toRelative(baselineFile.resolved) } : {}),
    ...(savedOutPath ? { outPath: savedOutPath } : {}),
    summary: report.summary,
    targets: report.targets,
    violations: report.violations,
    ...(comparison
      ? {
          comparison: {
            schemaVersion: comparison.schemaVersion,
            passed: comparison.passed,
            failOn: comparison.failOn,
            failOnExpiredWaivers: comparison.failOnExpiredWaivers,
            hasBaseline: comparison.hasBaseline,
            summary: comparison.summary,
            newViolations: comparison.newViolations,
            resolvedViolations: comparison.resolvedViolations,
            ...(Array.isArray(comparison.unscannedViolations) ? { unscannedViolations: comparison.unscannedViolations } : {}),
            persistedViolations: comparison.persistedViolations,
            waivedViolations: comparison.waivedViolations,
            expiredWaivers: comparison.expiredWaivers,
          },
        }
      : {}),
  };
}

export async function handleListWorkspaceRuns(
  sandbox: WorkspaceSandbox,
): Promise<{ workspace: string; runs: WorkspaceRunSummary[] }> {
  const runsRoot = path.join(sandbox.root, '.flowqa', 'runs');
  let entries: string[];
  try {
    const info = await lstat(runsRoot);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      return { workspace: sandbox.root, runs: [] };
    }
    entries = (await readdir(runsRoot)).sort().reverse();
  } catch {
    return { workspace: sandbox.root, runs: [] };
  }

  const runs: WorkspaceRunSummary[] = [];
  for (const name of entries.slice(0, 50)) {
    const dir = path.join(runsRoot, name);
    const reportPath = path.join(dir, 'qa-report.json');
    try {
      const dirStat = await lstat(dir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
      const fileStat = await lstat(reportPath);
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > MAX_READ_BYTES) continue;
      const raw = JSON.parse(await readFile(reportPath, 'utf8')) as Record<string, unknown>;
      const cases = Array.isArray(raw.cases) ? raw.cases as Record<string, unknown>[] : [];
      const passed = cases.filter(c => c.status === 'passed').length;
      const failed = cases.filter(c => c.status === 'failed' || c.status === 'error').length;
      runs.push({
        runId: typeof raw.runId === 'string' ? raw.runId : name,
        runDir: sandbox.toRelative(dir),
        suiteId: typeof raw.suiteId === 'string' ? raw.suiteId : 'unknown',
        status: typeof raw.status === 'string' ? raw.status : 'unknown',
        startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
        passed,
        failed,
        total: cases.length,
      });
    } catch {
      // Ignore unreadable or non-report entries
    }
  }
  return { workspace: sandbox.root, runs };
}
