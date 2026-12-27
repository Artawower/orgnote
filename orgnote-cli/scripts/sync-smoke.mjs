import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const transport = new URL('./sync-remote.mjs', import.meta.url).href;
const profile = `[[accounts]]
name = "alpha"
remoteAddress = "http://fixture.invalid"
token = "fake"
rootFolder = "~/vault"
logPath = "~/sync.log"
backupCount = 0
`;

function sync(home, protocol, { lostAck, checkpoint, held } = {}) {
  const args = ['--import', transport, cli, 'sync', '--account=alpha'];
  const env = {
    HOME: home,
    USERPROFILE: home,
    ...(checkpoint && protocol === 'V2' && { EXPECT_CHECKPOINT: checkpoint }),
    FIXTURE_DIR: home,
    ORGNOTE_SOCKET_ID: 'fixture-socket',
    ORGNOTE_CONFIG_PATH: join(home, 'profile.toml'),
    ...(protocol === 'Legacy' && { LEGACY: '1' }),
    ...(lostAck && { LOST_ACK: '1' }),
  };
  const result = spawnSync(process.execPath, args, {
    cwd: home,
    env,
    timeout: 10000,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, lostAck || held ? 1 : 0, result.stderr || result.stdout);
  if (held) assert.match(result.stdout + result.stderr, /unresolved conflicts or blocked paths/);
}

function saveAndSync(home, protocol) {
  const note = join(home, 'vault', 'note.org');
  const remote = () => JSON.parse(readFileSync(join(home, 'remote.json'), 'utf8'));
  mkdirSync(join(home, 'vault'));
  writeFileSync(join(home, 'profile.toml'), profile);
  writeFileSync(note, '* Draft\n');
  sync(home, protocol);
  assert.equal(remote().version, 1);
  writeFileSync(note, '* Draft\nSecond save\n');
  utimesSync(note, 1700000000, 1700000000);
  const before = statSync(note, { bigint: true });
  sync(home, protocol, { lostAck: true, checkpoint: 'position-0' });
  assert.equal(remote().version, 2);
  sync(home, protocol);
  sync(home, protocol, { checkpoint: 'position-2' });
  const after = statSync(note, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(readFileSync(note, 'utf8'), '* Draft\nSecond save\n');
  assert.equal(remote().content, readFileSync(note, 'utf8'));
  assert.equal(remote().version, 2);
  writeFileSync(note, '* Draft\nThird save\n');
  sync(home, protocol);
  assert.equal(remote().version, 3);
  assert.equal(remote().content, '* Draft\nThird save\n');
}

function downloadAndHoldDeletion(home, protocol) {
  const note = join(home, 'vault', 'note.org');
  const storage = join(home, 'remote.json');
  const content = '* Edited elsewhere\n';
  const contentHash = createHash('sha256').update(content).digest('hex');
  const incoming = { version: 4, content, contentHash };
  writeFileSync(storage, JSON.stringify(incoming));
  sync(home, protocol);
  assert.equal(readFileSync(note, 'utf8'), content);
  rmSync(note);
  sync(home, protocol, { held: true });
  assert.deepEqual(JSON.parse(readFileSync(storage, 'utf8')), incoming);
}

for (const protocol of ['V2', 'Legacy']) {
  const home = mkdtempSync(join(tmpdir(), 'orgnote-sync-'));
  try {
    saveAndSync(home, protocol);
    downloadAndHoldDeletion(home, protocol);
    process.stdout.write(`${protocol} save recovery passed\n`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
