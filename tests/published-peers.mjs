import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtureDir = fileURLToPath(new URL('./fixtures/published-peers/', import.meta.url));
const installCommand = 'npm ci --prefix tests/fixtures/published-peers';

export const publishedPeers = {
  skip: process.env.QA_MCP_TEST_PUBLISHED_PEERS !== '1' && 'Run in the published-peer integration step',
};

export async function requirePublishedPeer(name) {
  const readManifest = async dir => JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
  const fixture = await readManifest(fixtureDir);
  let peer;
  try {
    peer = await readManifest(path.join(fixtureDir, 'node_modules', name));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Missing published peer ${name}. Run ${installCommand} first.`, { cause: error });
  }
  assert.equal(peer.name, name);
  assert.equal(peer.version, fixture.dependencies[name], `Run ${installCommand} to restore the pinned version.`);
  return fixtureDir;
}
