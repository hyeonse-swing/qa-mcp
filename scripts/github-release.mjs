import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = '@ihyeon/qa-mcp';
const REPOSITORY = 'hyeonse-swing/qa-mcp';
const REGISTRY = 'https://registry.npmjs.org';
const PACKAGE_URL = `${REGISTRY}/@ihyeon%2fqa-mcp`;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[0-9a-f]{40}$/i;
const INTEGRITY = /^sha512-[A-Za-z0-9+/=]+$/;

export function validateReleaseInput(env, manifestVersion) {
  const version = env.QA_MCP_RELEASE_VERSION || manifestVersion;
  if (!VERSION.test(version ?? '') || version !== manifestVersion) {
    throw new Error('Release version must be a plain X.Y.Z matching package.json');
  }
  const sha = env.GITHUB_SHA;
  if (!SHA.test(sha ?? '') || /^0{40}$/.test(sha)) {
    throw new Error('GITHUB_SHA must be a commit SHA');
  }
  if (env.GITHUB_REPOSITORY !== REPOSITORY) {
    throw new Error('GitHub release requires the release repository');
  }
  if (env.GITHUB_REF !== 'refs/heads/main' || (env.GITHUB_EVENT_NAME !== 'push' && env.GITHUB_EVENT_NAME !== 'workflow_dispatch')) {
    throw new Error('GitHub release requires a push or workflow_dispatch on main');
  }
  if (env.QA_MCP_RELEASE_CANDIDATE !== 'true') {
    throw new Error('The npm release gate must approve this version');
  }
  if (!env.GH_TOKEN) {
    throw new Error('GH_TOKEN is required');
  }
  return {
    packageName: PACKAGE_NAME,
    repository: REPOSITORY,
    version,
    tag: `v${version}`,
    sha: sha.toLowerCase(),
  };
}

function compareVersions(a, b) {
  const left = VERSION.exec(a);
  const right = VERSION.exec(b);
  if (!left || !right) throw new Error('GitHub latest tag is not a stable vX.Y.Z version');
  for (let i = 1; i <= 3; i++) {
    const difference = BigInt(left[i]) - BigInt(right[i]);
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}

export function latestDecision(version, latestTag) {
  if (latestTag === null) return { latest: true, reason: 'no existing latest release' };
  if (typeof latestTag !== 'string' || !latestTag.startsWith('v') || !VERSION.test(latestTag.slice(1))) {
    return { latest: false, reason: 'existing latest tag is not a stable vX.Y.Z' };
  }
  return compareVersions(version, latestTag.slice(1)) > 0
    ? { latest: true, reason: 'newer than the current latest release' }
    : { latest: false, reason: 'current latest release is the same or newer' };
}

export function buildReleaseNotes({
  repository = REPOSITORY,
  packageName = PACKAGE_NAME,
  version,
  sha,
  integrity,
}) {
  if (!VERSION.test(version ?? '')) throw new Error('Release notes require a plain X.Y.Z version');
  if (!SHA.test(sha ?? '')) throw new Error('Release notes require a commit SHA');
  if (!INTEGRITY.test(integrity ?? '')) throw new Error('Release notes require a SHA-512 integrity hash');
  return [
    `- npm: [${packageName}@${version}](https://www.npmjs.com/package/${packageName}/v/${version})`,
    `- Install: \`npx -y ${packageName}@${version} doctor\``,
    `- Integrity (SHA-512): \`${integrity}\``,
    `- Source: [${sha}](https://github.com/${repository}/tree/${sha})`,
    `- Docs & Releases: [README.md](https://github.com/${repository}/blob/${sha}/README.md) · [Releases](https://github.com/${repository}/releases)`,
  ].join('\n');
}

export async function fetchPublishedMetadata(version, sha, request = fetch) {
  if (!VERSION.test(version ?? '')) throw new Error(`Expected a plain X.Y.Z version, got ${version}`);
  if (!SHA.test(sha ?? '')) throw new Error('Expected a commit SHA');
  const url = `${PACKAGE_URL}/${version}`;
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) {
    throw new Error(`npm ${PACKAGE_NAME}@${version} is not published`);
  }
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`, { cause: { status: response.status } });
  }
  const pkg = await response.json();
  if (!pkg || typeof pkg !== 'object' || pkg.name !== PACKAGE_NAME || pkg.version !== version) {
    throw new Error(`Unexpected npm metadata for ${PACKAGE_NAME}@${version}`);
  }
  const gitHead = typeof pkg.gitHead === 'string' ? pkg.gitHead.toLowerCase() : '';
  if (gitHead !== sha.toLowerCase()) {
    throw new Error(`npm ${PACKAGE_NAME}@${version} is not from commit ${sha}`);
  }
  const expectedTarball = `${REGISTRY}/${PACKAGE_NAME}/-/qa-mcp-${version}.tgz`;
  if (pkg.dist?.tarball !== expectedTarball) {
    throw new Error('Unexpected npm tarball URL');
  }
  const integrity = pkg.dist?.integrity;
  if (typeof integrity !== 'string' || !INTEGRITY.test(integrity)) {
    throw new Error(`npm ${PACKAGE_NAME}@${version} is missing a valid SHA-512 integrity hash`);
  }
  return { version: pkg.version, gitHead, integrity, tarball: pkg.dist.tarball };
}

function runGh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
  if (result.error) throw new Error(`GitHub CLI could not run: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function formatGhError(label, result) {
  const token = process.env.GH_TOKEN;
  const detail = token ? result.stderr.replaceAll(token, '[redacted]') : result.stderr;
  return new Error(`${label} failed (exit ${result.status}): ${detail.trim() || 'no details'}`);
}

function callGh(run, args, label, optionalNotFound = false) {
  const result = run(args);
  if (result.status === 0) return result.stdout;
  if (optionalNotFound && (/\bHTTP 404\b/.test(result.stderr) || /release not found/i.test(result.stderr))) {
    return null;
  }
  throw formatGhError(label, result);
}

function parseJsonObject(output, label) {
  try {
    const value = JSON.parse(output);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object');
    return value;
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

function apiJson(run, path, label, optional = false) {
  const output = callGh(run, ['api', '-X', 'GET', path], label, optional);
  if (output === null) return null;
  return parseJsonObject(output, label);
}

function viewRelease(run, repository, tag) {
  const output = callGh(
    run,
    ['release', 'view', tag, '--repo', repository, '--json', 'tagName,isDraft,isPrerelease,url,targetCommitish'],
    'Read GitHub release',
    true,
  );
  if (output === null) return null;
  return parseJsonObject(output, 'Read GitHub release');
}

function tagCommit(run, repository, tag, reference) {
  if (reference.ref !== `refs/tags/${tag}`) throw new Error('GitHub returned a different tag reference');
  let object = reference.object;
  const seen = new Set();
  for (let depth = 0; depth < 5; depth++) {
    if (!object || !SHA.test(object.sha ?? '')) throw new Error('GitHub tag has an invalid object SHA');
    if (object.type === 'commit') return object.sha.toLowerCase();
    if (object.type !== 'tag' || seen.has(object.sha)) throw new Error('GitHub tag cannot be resolved to a commit');
    seen.add(object.sha);
    const annotated = apiJson(run, `repos/${repository}/git/tags/${object.sha}`, 'Read annotated tag');
    object = annotated.object;
  }
  throw new Error('GitHub tag chain is too deep');
}

export async function ensureGitHubRelease(input, deps = {}) {
  const run = deps.run ?? runGh;
  const request = deps.request ?? fetch;
  const { repository, packageName = PACKAGE_NAME, version, tag, sha } = input;
  const normalizedSha = sha.toLowerCase();

  const npmMeta = await fetchPublishedMetadata(version, normalizedSha, request);

  const tagPath = `repos/${repository}/git/ref/tags/${tag}`;
  let reference = apiJson(run, tagPath, 'Read GitHub tag', true);
  const release = viewRelease(run, repository, tag);

  if (reference && tagCommit(run, repository, tag, reference) !== normalizedSha) {
    throw new Error(`${tag} already points to a different commit; refusing to rewrite it`);
  }
  if (release) {
    if (!reference) throw new Error(`${tag} has a release but no matching tag`);
    if (
      release.tagName !== tag ||
      release.isDraft === true ||
      release.isPrerelease === true ||
      (SHA.test(release.targetCommitish ?? '') && release.targetCommitish.toLowerCase() !== normalizedSha)
    ) {
      throw new Error(`${tag} has release metadata that does not match this stable commit`);
    }
    return { status: 'existing', tag, latest: null, url: release.url ?? '', integrity: npmMeta.integrity };
  }

  const latestRelease = apiJson(run, `repos/${repository}/releases/latest`, 'Read latest GitHub release', true);
  const decision = latestDecision(version, latestRelease ? latestRelease.tag_name : null);
  if (!reference) {
    callGh(
      run,
      ['api', '-X', 'POST', `repos/${repository}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${normalizedSha}`],
      'Create GitHub tag',
    );
    reference = apiJson(run, tagPath, 'Confirm GitHub tag');
    if (tagCommit(run, repository, tag, reference) !== normalizedSha) {
      throw new Error(`${tag} was created at a different commit`);
    }
  }

  const notes = buildReleaseNotes({
    repository,
    packageName,
    version,
    sha: normalizedSha,
    integrity: npmMeta.integrity,
  });
  const url = callGh(
    run,
    [
      'release', 'create', tag,
      '--repo', repository,
      '--target', normalizedSha,
      '--verify-tag',
      '--title', tag,
      '--notes', notes,
      '--generate-notes',
      `--latest=${decision.latest}`,
    ],
    'Create GitHub release',
  ).trim();
  return {
    status: 'created',
    tag,
    latest: decision.latest,
    reason: decision.reason,
    url,
    integrity: npmMeta.integrity,
  };
}

async function main() {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const input = validateReleaseInput(process.env, manifest.version);
  const result = await ensureGitHubRelease(input);
  console.log(`${result.tag}: ${result.status} GitHub release${result.latest === null ? '' : `; latest=${result.latest} (${result.reason})`}`);
  if (result.url) console.log(result.url);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
