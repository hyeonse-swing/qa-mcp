import { formatPrivateResult, safeToolError } from './privacy.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  handleAnalyzeErrors,
  handleCheckA11y,
  handleCheckBridgeTimeline,
  handleCompareRuns,
  handleListWorkspaceRuns,
  handleMeasurePerf,
  handleRecordReplay,
  handleRunFlow,
  handleTraceError,
  handleValidateContract,
} from './handlers.js';
import { OptionalPackageMissingError, type OptionalToolLoaders } from './optional-tools.js';
import { createWorkspaceSandbox, SandboxError, type WorkspaceSandbox } from './sandbox.js';

export interface CreateQaMcpServerOptions {
  workspace: string;
  version?: string;
  loaders?: OptionalToolLoaders;
  searchDirs?: readonly string[];
}

export interface QaMcpServerHandle {
  server: McpServer;
  sandbox: WorkspaceSandbox;
}

function formatToolSuccess(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: formatPrivateResult(payload) }],
  };
}

function formatToolError(error: unknown) {
  const payload: Record<string, unknown> = {
    error: safeToolError(error),
  };
  if (error instanceof SandboxError) {
    payload.code = error.code;
  } else if (error instanceof OptionalPackageMissingError) {
    payload.code = 'OPTIONAL_DEPENDENCY_MISSING';
    payload.packageName = error.packageName;
    payload.installCommand = error.installCommand;
  }
  return {
    isError: true,
    content: [{ type: 'text' as const, text: formatPrivateResult(payload) }],
  };
}

export async function createQaMcpServer(
  options: CreateQaMcpServerOptions,
): Promise<QaMcpServerHandle> {
  const sandbox = await createWorkspaceSandbox(options.workspace);
  const loaders = options.loaders ?? {};
  const searchDirs = options.searchDirs ?? [];

  const server = new McpServer({
    name: '@ihyeon/qa-mcp',
    version: options.version ?? '0.3.7',
  });

  server.tool(
    'qa_validate_contract',
    'Validate 11 @ihyeon JSON contracts (Browser Error Log v1 export, event reference, Error to Test profile-1, Flow QA suite-1, report-1, journey-report-1, perf-median report-1 & budget-1, webview-bridge-mock timeline-1, a11y-gate report-1 & baseline-1) or cross-contract pairs (suite+report, errors+reference, errors+profile, perf-report+budget, a11y-report+baseline) locally with zero optional peer dependencies.',
    {
      json: z.string().optional().describe('Inline JSON content to validate.'),
      filePath: z.string().optional().describe('Workspace-relative path to a JSON file.'),
      secondaryJson: z.string().optional().describe('Optional second inline JSON for cross-contract pair check (e.g. qa-report.json or event reference).'),
      secondaryFilePath: z.string().optional().describe('Optional second workspace-relative JSON file for pair check.'),
    },
    async args => {
      try {
        const result = await handleValidateContract(sandbox, args);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_analyze_errors',
    'Group browser errors and draft regression test candidates using @ihyeon/error-to-test. Preserves the human review gate.',
    {
      inputPath: z.string().optional().describe('Workspace-relative path to errors.json / JSONL / text file.'),
      inlineText: z.string().optional().describe('Inline error export JSON or plain error text.'),
      profilePath: z.string().optional().describe('Optional workspace-relative path to an error-to-test/profile-1 JSON file.'),
      outDir: z.string().optional().describe('Optional workspace-relative output directory to write the verified analysis bundle.'),
      top: z.number().int().min(1).max(100).optional().describe('Maximum candidate groups to generate (1-100).'),
      minCount: z.number().int().min(1).max(10000).optional().describe('Minimum occurrences per group.'),
      format: z.enum(['auto', 'json', 'jsonl', 'text']).optional().describe('Input format override.'),
    },
    async args => {
      try {
        const result = await handleAnalyzeErrors(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_trace_error',
    'Trace a Browser Error Log eventId (and optional project) inside a verified @ihyeon/error-to-test analysis directory.',
    {
      analysisDir: z.string().describe('Workspace-relative path to a saved Error to Test analysis directory.'),
      eventId: z.string().min(1).describe('Event ID to trace.'),
      project: z.string().min(1).optional().describe('Optional project name to disambiguate shared event IDs.'),
      targetFingerprint: z.string().optional().describe('Optional Flow QA target SHA-256 fingerprint filter.'),
    },
    async args => {
      try {
        const result = await handleTraceError(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_run_flow',
    'Validate and run a reviewed Flow QA suite against a configured workspace target using @ihyeon/flow-qa. Supports dryRun and linked failed-case reruns.',
    {
      suitePath: z.string().describe('Workspace-relative path to a flow-qa/suite-1 JSON file.'),
      targetName: z.string().min(1).optional().describe('Target name configured in workspace .flowqa/config.json (optional when rerunFromRunDir is provided).'),
      caseIds: z.array(z.string().min(1)).optional().describe('Optional subset of case IDs to run.'),
      rerunFromRunDir: z.string().optional().describe('Optional workspace-relative path to a previous run directory to rerun only failed/error cases linked to that run.'),
      dryRun: z.boolean().optional().describe('Validate and preview selection without launching a browser.'),
    },
    async args => {
      try {
        const result = await handleRunFlow(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_compare_runs',
    'Compare two saved Flow QA run directories inside the workspace and return case transitions plus per-step diff evidence (lastCommonPassedStep / firstDifferenceStep).',
    {
      baselineRunDir: z.string().describe('Workspace-relative path to the baseline Flow QA run directory or qa-report.json.'),
      currentRunDir: z.string().describe('Workspace-relative path to the current Flow QA run directory or qa-report.json.'),
    },
    async args => {
      try {
        const result = await handleCompareRuns(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_record_replay',
    'Record a saved Flow QA run into a captioned MP4 or FFmpeg-free WebM video using @ihyeon/demo-video.',
    {
      runDir: z.string().describe('Workspace-relative path to a saved Flow QA run directory containing suite.json and qa-report.json.'),
      caseId: z.string().min(1).describe('Case ID to replay.'),
      outPath: z.string().describe('Workspace-relative output video path (.mp4 or .webm).'),
      format: z.enum(['mp4', 'webm']).optional().describe('Output format: "mp4" (requires FFmpeg) or "webm" (FFmpeg-free Playwright recording).'),
      lang: z.enum(['en', 'ko']).optional().describe('Caption language ("en" or "ko").'),
      allowRemote: z.boolean().optional().describe('Allow replay against a verified remote test site only if the server operator also enabled QA_MCP_ALLOW_REMOTE_REPLAY=1.'),
      maskSelectors: z.array(z.string().min(1).max(512)).max(40).optional().describe('Additional elements to cover when recording.'),
      dryRun: z.boolean().optional().describe('Validate inputs without launching Playwright or writing video.'),
    },
    async args => {
      try {
        const result = await handleRecordReplay(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_measure_perf',
    'Measure multi-run Lighthouse medians/IQR or compare two perf-median/report-1 JSON reports (with optional perf-median/budget-1 gate and Markdown/HTML/JSON output) using @ihyeon/perf-median.',
    {
      baselinePath: z.string().optional().describe('Workspace-relative path to baseline perf-median/report-1 JSON (compare mode).'),
      currentPath: z.string().optional().describe('Workspace-relative path to current perf-median/report-1 JSON (compare mode).'),
      budgetPath: z.string().optional().describe('Optional workspace-relative path to a perf-median/budget-1 JSON file (compare mode).'),
      failOnEnvMismatch: z.boolean().optional().describe('Fail comparison when baseline and current environments differ (compare mode).'),
      url: z.string().optional().describe('Target HTTP/HTTPS URL to measure via Lighthouse (measure mode).'),
      serveDir: z.string().optional().describe('Workspace-relative static directory to serve and measure (measure mode).'),
      routePath: z.string().optional().describe('Route path to measure under serveDir (defaults to "/").'),
      runs: z.number().int().min(1).max(25).optional().describe('Number of measured Lighthouse runs (1-25, default 3).'),
      warmup: z.number().int().min(0).max(5).optional().describe('Number of warmup runs before measurement (0-5, default 0).'),
      preset: z.enum(['mobile', 'desktop']).optional().describe('Lighthouse preset ("mobile" or "desktop").'),
      outPath: z.string().optional().describe('Optional workspace-relative output path (measure: .json; compare: .json, .md, or .html).'),
    },
    async args => {
      try {
        const result = await handleMeasurePerf(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_check_bridge_timeline',
    'Validate and inspect a webview-bridge-mock/timeline-1 JSON export locally with zero optional peer dependencies. Summarizes per-adapter/per-channel counts, bridge errors, latency, missing expected channels, and eviction state.',
    {
      filePath: z.string().optional().describe('Workspace-relative path to a webview-bridge-mock/timeline-1 JSON file.'),
      json: z.string().optional().describe('Inline webview-bridge-mock/timeline-1 JSON content.'),
      expectedChannels: z.array(z.string().min(1)).optional().describe('Optional list of bridge channel names expected to appear in the timeline.'),
      maxLatencyMs: z.number().min(0).optional().describe('Optional maximum allowed durationMs per bridge entry.'),
      failOnErrors: z.boolean().optional().describe('Fail check when any entry has status "error" (default: true).'),
      failOnEvictions: z.boolean().optional().describe('Fail check when evictedCount > 0 (default: false).'),
    },
    async args => {
      try {
        const result = await handleCheckBridgeTimeline(sandbox, args);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.tool(
    'qa_check_a11y',
    'Scan WCAG 2.0/2.1 A/AA accessibility across light/dark themes and desktop/mobile viewports (url / serveDir) or compare an a11y-gate/report-1 against an a11y-gate/baseline-1 (with waiver expiration checks and .json/.md/.html output) using @ihyeon/a11y-gate.',
    {
      baselinePath: z.string().optional().describe('Workspace-relative path to an a11y-gate/baseline-1 JSON file (required in compare mode; optional in scan mode).'),
      currentPath: z.string().optional().describe('Workspace-relative path to an a11y-gate/report-1 JSON file (compare mode).'),
      url: z.string().optional().describe('Target HTTP/HTTPS URL to audit via Playwright + axe-core (scan mode).'),
      serveDir: z.string().optional().describe('Workspace-relative static directory to serve and audit (scan mode).'),
      routes: z.array(z.string().min(1)).optional().describe('Optional list of routes to scan (e.g. ["/", "/about"]).'),
      themes: z.array(z.enum(['light', 'dark'])).optional().describe('Optional color schemes to scan (default: ["light", "dark"]).'),
      viewports: z.array(z.string().min(1)).optional().describe('Optional viewports to scan (e.g. ["desktop", "mobile", "1440x900"]).'),
      tags: z.array(z.string().min(1)).optional().describe('Optional WCAG/axe tags (default: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).'),
      failOn: z.enum(['minor', 'moderate', 'serious', 'critical']).optional().describe('Minimum new violation impact severity to fail the gate (default: "minor").'),
      failOnExpiredWaivers: z.boolean().optional().describe('Fail comparison when any baseline waiver is expired (default: true).'),
      outPath: z.string().optional().describe('Optional workspace-relative output path (.json, .md, or .html).'),
    },
    async args => {
      try {
        const result = await handleCheckA11y(sandbox, args, loaders, searchDirs);
        return formatToolSuccess(result);
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  server.resource(
    'workspace-runs',
    'qa://workspace/runs',
    {
      description: 'Read-only JSON list of saved Flow QA runs inside the active workspace (.flowqa/runs).',
      mimeType: 'application/json',
    },
    async uri => {
      const summary = await handleListWorkspaceRuns(sandbox);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: formatPrivateResult({ ...summary, workspace: '.' }),
          },
        ],
      };
    },
  );

  return { server, sandbox };
}
