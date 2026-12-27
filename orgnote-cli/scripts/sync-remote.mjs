import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, globalAgent } from 'node:http';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';

const { FIXTURE_DIR, ORGNOTE_SOCKET_ID, LOST_ACK, LEGACY } = process.env;
const storage = join(FIXTURE_DIR, 'remote.json');
const remote = existsSync(storage) ? JSON.parse(readFileSync(storage, 'utf8')) : { version: 0 };
const generation = 'fixture-generation';
const path = '/note.org';
const updatedAt = '2026-01-01T00:00:00Z';

function feed(request) {
  if (!LEGACY) assert.equal(request.headers['x-sync-protocol'], '2');
  if (process.env.EXPECT_CHECKPOINT) {
    assert.equal(request.headers['x-sync-checkpoint'], process.env.EXPECT_CHECKPOINT);
  }
  const { version, contentHash } = remote;
  const checkpoint = `position-${version}`;
  const unchanged = request.headers['x-sync-checkpoint'] === checkpoint;
  const file = { path, updatedAt, contentHash, version, deleted: false };
  return {
    changes: version && !unchanged ? [file] : [],
    serverTime: updatedAt,
    hasMore: false,
    ...(!LEGACY && { generation, checkpoint }),
  };
}

async function upload(request, response) {
  assert.equal(request.headers['x-sync-generation'], LEGACY ? undefined : generation);
  const body = new Response(request, { headers: request.headers });
  const form = await body.formData();
  assert.equal(form.get('filePath'), path);
  assert.equal(form.get('expectedVersion'), remote.version ? String(remote.version) : null);
  const content = await form.get('file').text();
  const contentHash = createHash('sha256').update(content).digest('hex');
  assert.equal(request.headers['x-content-hash'], contentHash);
  const version = remote.version + 1;
  Object.assign(remote, { content, contentHash, version });
  writeFileSync(storage, JSON.stringify(remote));
  if (LOST_ACK) return response.destroy();
  response.end(JSON.stringify({ data: { version } }));
}

async function handleRequest(request, response) {
  assert.ok(ORGNOTE_SOCKET_ID);
  assert.equal(request.headers['x-socket-id'], ORGNOTE_SOCKET_ID);
  response.setHeader('Connection', 'close');
  const url = new URL(request.url, 'http://fixture.invalid');
  const route = `${request.method} ${url.pathname}`;
  if (route === 'GET /sync/changes') return response.end(JSON.stringify({ data: feed(request) }));
  if (route === 'PUT /sync/files') return upload(request, response);
  assert.equal(route, 'GET /sync/files');
  assert.equal(url.searchParams.get('path'), path);
  response.setHeader('x-file-version', remote.version);
  response.setHeader('x-content-hash', remote.contentHash);
  response.end(remote.content);
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    // A fixture failure must not look like the CLI's expected exit 1 on a lost acknowledgement.
    process.stderr.write(`${error.stack}\n`);
    process.exit(70);
  });
});

// Keep the bundled Axios transport and HTTP parser, but never open a network socket.
globalAgent.createConnection = ({ host }) => {
  assert.equal(host, 'fixture.invalid');
  const [client, peer] = duplexPair();
  client.setTimeout = () => client;
  server.emit('connection', peer);
  return client;
};
