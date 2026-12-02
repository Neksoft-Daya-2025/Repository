const path = require('node:path');
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../apps/backend/tsconfig.json');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ScanService } = require('../apps/backend/src/modules/scanning/scan.service');
function fixture() {
  const calls = { scans: 0, moves: 0, updates: [] };
  const version = { id: 'v1', fileId: 'f1', storagePath: 'quarantine/2026/12/key.pdf', storageKey: 'key.pdf', scanStatus: 'FAILED', file: { originalName: 'certificate.pdf' } };
  const db = {
    fileVersion: {
      findUniqueOrThrow: async () => version,
      updateMany: async ({ where }) => { assert.deepEqual(where.scanStatus.in, ['PENDING', 'FAILED']); return { count: 1 }; },
      update: async ({ data }) => { calls.updates.push(data); return {}; }
    },
    auditLog: { create: async () => ({}) }, user: { findMany: async () => [] },
    $transaction: async (operations) => Promise.all(operations)
  };
  const storage = {
    getAbsolutePath: async (source) => '/storage/' + source,
    moveToOriginals: async () => { calls.moves++; return 'originals/2026/12/key.pdf'; }
  };
  const scanner = { scanFile: async () => { calls.scans++; return { status: 'clean', raw: 'OK' }; } };
  return { service: new ScanService(db, {}, storage, scanner), db, storage, scanner, calls, version };
}
test('recovers a file already moved to originals and still performs antivirus scanning', async () => {
  const f = fixture();
  f.storage.getAbsolutePath = async (source) => {
    if (source.startsWith('quarantine/')) throw Object.assign(new Error('Missing quarantine'), { code: 'ENOENT' });
    return '/storage/' + source;
  };
  const result = await f.service.scanVersion('v1');
  assert.equal(result.status, 'CLEAN'); assert.equal(f.calls.scans, 1); assert.equal(f.calls.moves, 0);
  assert.deepEqual(f.calls.updates[0], { scanStatus: 'CLEAN', storagePath: 'originals/2026/12/key.pdf' });
});
test('duplicate jobs cannot claim a clean or in-progress version', async () => {
  for (const status of ['CLEAN', 'SCANNING', 'INFECTED']) {
    const f = fixture(); f.version.scanStatus = status; f.db.fileVersion.updateMany = async () => ({ count: 0 });
    assert.equal((await f.service.scanVersion('v1')).status, status);
    assert.equal(f.calls.scans, 0); assert.equal(f.calls.moves, 0);
  }
});
test('missing originals remain failed rather than being marked clean', async () => {
  const f = fixture(); f.storage.getAbsolutePath = async () => { throw Object.assign(new Error('Missing file'), { code: 'ENOENT' }); };
  assert.equal((await f.service.scanVersion('v1')).status, 'FAILED');
  assert.equal(f.calls.scans, 0);
});
test('recovered originals flagged by antivirus remain blocked', async () => {
  const f = fixture();
  f.storage.getAbsolutePath = async (source) => { if (source.startsWith('quarantine/')) throw Object.assign(new Error('Missing'), { code: 'ENOENT' }); return source; };
  f.scanner.scanFile = async () => ({ status: 'infected', raw: 'FOUND', signature: 'test-signature' });
  assert.equal((await f.service.scanVersion('v1')).status, 'INFECTED');
  assert.equal(f.calls.moves, 0);
});
