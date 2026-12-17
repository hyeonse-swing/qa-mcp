import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

export class SandboxError extends Error {
  readonly code: 'INVALID_PATH' | 'OUTSIDE_WORKSPACE' | 'SYMLINK_ESCAPE' | 'MISSING_WORKSPACE';

  constructor(
    code: 'INVALID_PATH' | 'OUTSIDE_WORKSPACE' | 'SYMLINK_ESCAPE' | 'MISSING_WORKSPACE',
    message: string,
  ) {
    super(message);
    this.name = 'SandboxError';
    this.code = code;
  }
}

export interface WorkspaceSandbox {
  readonly root: string;
  resolveExisting(inputPath: string): Promise<string>;
  resolveOutput(inputPath: string): Promise<string>;
  toRelative(absolutePath: string): string;
}

const SENSITIVE_ENV_KEY = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY|AUTH|COOKIE|CREDENTIAL|AWS_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN)/i;

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertSafeInput(inputPath: string): string {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new SandboxError('INVALID_PATH', 'Path must be a non-empty string.');
  }
  if (inputPath.includes('\0')) {
    throw new SandboxError('INVALID_PATH', 'Path must not contain null bytes.');
  }
  return inputPath.trim();
}

export async function createWorkspaceSandbox(rootDir: string): Promise<WorkspaceSandbox> {
  if (typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new SandboxError('MISSING_WORKSPACE', 'Workspace root path must be a non-empty string.');
  }
  let canonicalRoot: string;
  try {
    const info = await lstat(rootDir);
    if (!info.isDirectory() && !info.isSymbolicLink()) {
      throw new SandboxError('MISSING_WORKSPACE', `Workspace root is not a directory: ${rootDir}`);
    }
    canonicalRoot = await realpath(rootDir);
    const realInfo = await lstat(canonicalRoot);
    if (!realInfo.isDirectory()) {
      throw new SandboxError('MISSING_WORKSPACE', `Workspace root is not a directory: ${rootDir}`);
    }
  } catch (error) {
    if (error instanceof SandboxError) throw error;
    throw new SandboxError('MISSING_WORKSPACE', `Workspace directory does not exist: ${rootDir}`);
  }

  return {
    root: canonicalRoot,

    async resolveExisting(inputPath: string): Promise<string> {
      const cleaned = assertSafeInput(inputPath);
      const lexical = path.resolve(canonicalRoot, cleaned);
      if (!isInsideRoot(canonicalRoot, lexical)) {
        throw new SandboxError(
          'OUTSIDE_WORKSPACE',
          `Path escapes workspace boundary: ${inputPath}`,
        );
      }
      let resolved: string;
      try {
        resolved = await realpath(lexical);
      } catch {
        throw new SandboxError('INVALID_PATH', `Path does not exist inside workspace: ${inputPath}`);
      }
      if (!isInsideRoot(canonicalRoot, resolved)) {
        throw new SandboxError(
          'SYMLINK_ESCAPE',
          `Path resolves via symlink outside workspace boundary: ${inputPath}`,
        );
      }
      return resolved;
    },

    async resolveOutput(inputPath: string): Promise<string> {
      const cleaned = assertSafeInput(inputPath);
      const lexical = path.resolve(canonicalRoot, cleaned);
      if (!isInsideRoot(canonicalRoot, lexical)) {
        throw new SandboxError(
          'OUTSIDE_WORKSPACE',
          `Output path escapes workspace boundary: ${inputPath}`,
        );
      }

      // Walk up until we find the nearest existing ancestor and verify its realpath stays inside root.
      let probe = lexical;
      const missingSegments: string[] = [];
      while (true) {
        try {
          const stat = await lstat(probe);
          if (stat.isSymbolicLink()) {
            const target = await realpath(probe);
            if (!isInsideRoot(canonicalRoot, target)) {
              throw new SandboxError(
                'SYMLINK_ESCAPE',
                `Output path traverses a symlink outside workspace: ${inputPath}`,
              );
            }
          }
          const realAncestor = await realpath(probe);
          if (!isInsideRoot(canonicalRoot, realAncestor)) {
            throw new SandboxError(
              'SYMLINK_ESCAPE',
              `Output path resolves outside workspace boundary: ${inputPath}`,
            );
          }
          const finalPath = missingSegments.length
            ? path.join(realAncestor, ...missingSegments.reverse())
            : realAncestor;
          if (!isInsideRoot(canonicalRoot, finalPath)) {
            throw new SandboxError(
              'OUTSIDE_WORKSPACE',
              `Output path escapes workspace boundary: ${inputPath}`,
            );
          }
          return finalPath;
        } catch (error) {
          if (error instanceof SandboxError) throw error;
          const parent = path.dirname(probe);
          if (parent === probe) {
            throw new SandboxError(
              'OUTSIDE_WORKSPACE',
              `Unable to resolve output path inside workspace: ${inputPath}`,
            );
          }
          missingSegments.push(path.basename(probe));
          probe = parent;
        }
      }
    },

    toRelative(absolutePath: string): string {
      const rel = path.relative(canonicalRoot, absolutePath);
      if (!rel) return '.';
      return rel.split(path.sep).join('/');
    },
  };
}

/** Return a filtered environment map omitting common secret/token variables. */
export function safeChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY.test(key)) continue;
    result[key] = value;
  }
  return result;
}
