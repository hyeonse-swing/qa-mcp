import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type OptionalPeerName =
  | '@ihyeon/error-to-test'
  | '@ihyeon/flow-qa'
  | '@ihyeon/demo-video'
  | '@ihyeon/browser-error-log-protocol';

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
  loadErrorToTest?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadFlowQa?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadDemoVideo?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
  loadProtocol?: (workspaceRoot: string) => Promise<Record<string, unknown>>;
}

export interface OptionalToolStatus {
  packageName: OptionalPeerName;
  installed: boolean;
  resolvedPath?: string;
  version?: string;
  installCommand: string;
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
      // package.json might not be exported in older packages; locate via entry parent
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
