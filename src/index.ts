import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQaMcpServer as createServerCore, type CreateQaMcpServerOptions, type QaMcpServerHandle } from './core/server.js';
import { inspectOptionalTools as inspectCore, type OptionalToolStatus } from './core/optional-tools.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packageJson = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { version: string };

export const PACKAGE_VERSION = packageJson.version;

export function createQaMcpServer(options: CreateQaMcpServerOptions): Promise<QaMcpServerHandle> {
  return createServerCore({
    ...options,
    version: options.version ?? PACKAGE_VERSION,
    searchDirs: [...(options.searchDirs ?? []), packageRoot],
  });
}

export function inspectOptionalTools(workspaceRoot: string): OptionalToolStatus[] {
  return inspectCore(workspaceRoot, [packageRoot]);
}

export {
  buildClientConfigSnippet,
  isSupportedMcpClient,
  SUPPORTED_MCP_CLIENTS,
  type ClientConfigSnippetResult,
  type McpClientTarget,
} from './core/config-snippet.js';
export {
  detectContractKind,
  validateContractJson,
  validateContractPairJson,
  validateContractValue,
  type ContractIssue,
  type ContractKind,
  type ContractValidationResult,
  type PairValidationResult,
} from './core/contracts.js';
export {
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
  type A11yFailOnImpact,
  type A11yThemeMode,
  type AnalyzeErrorsInput,
  type BridgeTimelineCheckResult,
  type BridgeTimelineErrorSummary,
  type BridgeTimelineViolation,
  type CheckA11yInput,
  type CheckBridgeTimelineInput,
  type CompareRunsInput,
  type MeasurePerfInput,
  type RecordReplayInput,
  type RunFlowInput,
  type TraceErrorInput,
  type ValidateContractInput,
  type WorkspaceRunSummary,
} from './core/handlers.js';
export {
  ALL_OPTIONAL_PEERS,
  loadOptionalPackage,
  OptionalPackageMissingError,
  resolveOptionalPackagePath,
  type OptionalPeerName,
  type OptionalToolLoaders,
  type OptionalToolStatus,
} from './core/optional-tools.js';
export {
  createWorkspaceSandbox,
  safeChildEnv,
  SandboxError,
  type WorkspaceSandbox,
} from './core/sandbox.js';
export type { CreateQaMcpServerOptions, QaMcpServerHandle } from './core/server.js';
