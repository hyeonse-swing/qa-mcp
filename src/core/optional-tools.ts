import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type OptionalPeerName =
  | '@ihyeon/a11y-gate'
  | '@ihyeon/error-to-test'
  | '@ihyeon/flow-qa'
  | '@ihyeon/demo-video'
  | '@ihyeon/browser-error-log-protocol'
  | '@ihyeon/perf-median'
  | '@ihyeon/webview-bridge-mock';

export class OptionalPackageMissingError extends Error {
  readonly packageName: OptionalPeerName;
  readonly installCommand: string;

  constructor(packageName: OptionalPeerName, reason?: string) {
    const installCommand = `npm install ${packageName}`;
    super(
      `Optional package "${packageName}" is not installed.${reason ? ` (${reason})` : ''} Install it in your workspace or globally: ${installCommand}`,
    );
    this.name = 'OptionalPackageMissingError';
    this.packageName = packageName;
    this.installCommand = installCommand;
  }
}

export interface OptionalToolLoaders {
  loadA11yGate?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadErrorToTest?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadFlowQa?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadDemoVideo?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadProtocol?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadPerfMedian?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadWebviewBridgeMock?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
}

export interface OptionalToolStatus {
  packageName: OptionalPeerName;
  installed: boolean;
  resolvedPath?: string;
  version?: string;
  installCommand: string;
}

function readPackageVersionFromEntry(entryPath: string, expectedName: string): string | undefined {
  let dir = path.dirname(entryPath);
  for (let depth = 0; depth < 8; depth++) {
    const pkgPath = path.join(dir, 'package.json');
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string };
      if (parsed.name === expectedName && typeof parsed.version === 'string') {
        return parsed.version;
      }
    } catch {
      // Keep walking upward toward package root.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function tryResolveFromDir(packageName: string, baseDir: string): { entry: string; version?: string } | null {
  try {
    const req = createRequire(path.join(baseDir, '__qa_mcp_resolver__.cjs'));
    const entry = req.resolve(packageName);
    let version: string | undefined;
    try {
      const pkg = req(`${packageName}/package.json`) as { version?: string };
      version = pkg.version;
    } catch {
      // package.json is often not listed in strict exports maps; walk upward from resolved entry.
      version = readPackageVersionFromEntry(entry, packageName);
    }
    return { entry, version };
  } catch {
    return null;
  }
}

export function resolveOptionalPackagePath(
  packageName: OptionalPeerName,
  workspaceRoot: string,
  searchDirs: readonly string[] = [],
): { entry: string; version?: string } | null {
  const dirs = [workspaceRoot, ...searchDirs, process.cwd()];
  for (const dir of dirs) {
    if (!dir) continue;
    const hit = tryResolveFromDir(packageName, dir);
    if (hit) return hit;
  }
  return null;
}

export async function loadOptionalPackage(
  packageName: OptionalPeerName,
  workspaceRoot: string,
  searchDirs: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const resolved = resolveOptionalPackagePath(packageName, workspaceRoot, searchDirs);
  if (resolved) {
    try {
      const mod = (await import(pathToFileURL(resolved.entry).href)) as Record<string, unknown>;
      if (mod.default && typeof mod.default === 'object') {
        return { ...(mod.default as Record<string, unknown>), ...mod };
      }
      return mod;
    } catch (error) {
      throw new OptionalPackageMissingError(
        packageName,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  try {
    return (await import(packageName)) as Record<string, unknown>;
  } catch {
    throw new OptionalPackageMissingError(packageName);
  }
}

export const ALL_OPTIONAL_PEERS: readonly OptionalPeerName[] = [
  '@ihyeon/browser-error-log-protocol',
  '@ihyeon/error-to-test',
  '@ihyeon/flow-qa',
  '@ihyeon/demo-video',
  '@ihyeon/perf-median',
  '@ihyeon/webview-bridge-mock',
  '@ihyeon/a11y-gate',
];

export function inspectOptionalTools(
  workspaceRoot: string,
  searchDirs: readonly string[] = [],
): OptionalToolStatus[] {
  return ALL_OPTIONAL_PEERS.map(packageName => {
    const found = resolveOptionalPackagePath(packageName, workspaceRoot, searchDirs);
    return {
      packageName,
      installed: Boolean(found),
      ...(found ? { resolvedPath: found.entry, ...(found.version ? { version: found.version } : {}) } : {}),
      installCommand: `npm install ${packageName}`,
    };
  });
}
