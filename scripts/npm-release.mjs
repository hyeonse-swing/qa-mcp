import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const name = '@ihyeon/qa-mcp';
const registry = 'https://registry.npmjs.org';
const packageUrl = `${registry}/@ihyeon%2fqa-mcp`;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function versionParts(version) {
  const match = stableVersion.exec(version ?? '');
  if (!match) throw new Error(`Expected a stable X.Y.Z version, got ${version}`);
  return match.slice(1).map(BigInt);
}

function newer(version, previous) {
  const current = versionParts(version);
  const before = versionParts(previous);
  const difference = current.findIndex((part, index) => part !== before[index]);
  return difference !== -1 && current[difference] > before[difference];
}

export function packageVersion(manifest, lock) {
  if ([manifest, lock, lock.packages?.['']].some(pkg => pkg?.name !== name || pkg.version !== manifest.version)) {
    throw new Error('The package name and version must match in package.json and package-lock.json');
  }
  versionParts(manifest.version);
  return manifest.version;
}

export function versionChanged(version, previous) {
  if (version === previous) return false;
  if (!newer(version, previous)) throw new Error(`Version ${version} must increase from ${previous}`);
  return true;
}

export function shouldPublish(version, published, latest) {
  if (published) return false;
  if (latest === null) return true;
  if (!newer(version, latest)) throw new Error(`Version ${version} must exceed npm latest ${latest}`);
  return true;
}

async function registryResponse(url, request) {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`, { cause: { status: response.status } });
  return response;
}

async function metadata(version, request = fetch) {
  const response = await registryResponse(`${packageUrl}/${version}`, request);
  if (!response) return null;
  const pkg = await response.json();
  if (pkg.name !== name || (version !== 'latest' && pkg.version !== version)) {
    throw new Error(`Unexpected npm metadata for ${name}@${version}`);
  }
  return pkg;
}

export async function confirmRelease(version, sha, requireLatest, request = fetch) {
  const pkg = await metadata(version, request);
  if (!pkg) return false;
  if (pkg.gitHead !== sha) throw new Error(`npm ${name}@${version} is not from commit ${sha}`);
  const url = `${registry}/${name}/-/qa-mcp-${version}.tgz`;
  if (pkg.dist?.tarball !== url) throw new Error('Unexpected npm tarball URL');
  const response = await registryResponse(url, request);
  if (!response) return false;
  const integrity = `sha512-${createHash('sha512').update(Buffer.from(await response.arrayBuffer())).digest('base64')}`;
  if (integrity !== pkg.dist.integrity) throw new Error('npm tarball integrity mismatch');
  return !requireLatest || (await metadata('latest', request))?.version === version;
}

async function verify(version, isNewPublish) {
  const deadline = Date.now() + 10 * 60_000;
  do {
    try {
      if (await confirmRelease(version, process.env.GITHUB_SHA, isNewPublish)) {
        console.log(`npm confirms ${name}@${version} and its tarball for ${process.env.GITHUB_SHA}`);
        return;
      }
    } catch (error) {
      const { status, code } = error.cause ?? {};
      if (error.name !== 'TimeoutError' && !code && status !== 429 && !(status >= 500)) throw error;
      console.log(`Retrying npm after ${status ?? code ?? error.name}`);
    }
    await new Promise(resolve => setTimeout(resolve, 15_000));
  } while (Date.now() < deadline);
  throw new Error(`npm did not confirm ${name}@${version} and its tarball within 10 minutes`);
}

async function main(mode) {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const version = packageVersion(manifest, lock);
  if (mode === 'verify') return verify(version, process.env.REQUIRE_LATEST === 'true');
  if (mode !== 'gate') throw new Error('Usage: node scripts/npm-release.mjs gate|verify');

  if (process.env.GITHUB_EVENT_NAME === 'push') {
    const { before } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    if (/^[0-9a-f]{40}$/.test(before ?? '') && !/^0{40}$/.test(before)) {
      const previous = JSON.parse(execFileSync('git', ['show', `${before}:package.json`], { encoding: 'utf8' }));
      if (!versionChanged(version, previous.version)) {
        await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ncandidate=false\npublish=false\n`);
        console.log(`${name}@${version}: version unchanged`);
        return;
      }
    }
  }

  const [published, latest] = await Promise.all([metadata(version), metadata('latest')]);
  const publish = shouldPublish(version, published, latest ? latest.version : null);
  const publishedForSha = Boolean(
    published &&
    process.env.GITHUB_SHA &&
    typeof published.gitHead === 'string' &&
    published.gitHead.toLowerCase() === process.env.GITHUB_SHA.toLowerCase()
  );
  const candidate = publish || process.env.GITHUB_EVENT_NAME === 'push' || publishedForSha;
  await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ncandidate=${candidate}\npublish=${publish}\n`);
  console.log(`${name}@${version}: ${publish ? 'ready to publish' : 'already published'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
