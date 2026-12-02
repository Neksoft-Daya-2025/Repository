const path = require('node:path');
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../apps/backend/tsconfig.json');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { RepositoryService } = require('../apps/backend/src/modules/repository/repository.service');

const token = 'a'.repeat(64);
const actor = { id: 'owner', roles: [], email: 'owner@example.test' };
function fixture() {
  const file = { id: 'f1', folderId: 'folder', createdById: 'owner', isDeleted: false, originalName: 'test.txt',
    currentVersion: { id: 'v1', scanStatus: 'CLEAN', storagePath: 'originals/test.txt' } };
  const link = { id: 'link', file, fileId: file.id, versionId: 'v1', createdById: 'owner', expiresAt: new Date(Date.now() + 86400000), revokedAt: null };
  const calls = { reads: 0, writes: [], audits: [] };
  const db = {
    repositoryFile: { findUnique: async () => file },
    publicFileLink: {
      findUnique: async ({ where }) => { assert.equal(where.tokenHash, createHash('sha256').update(token).digest('hex')); return link; },
      create: async ({ data }) => { calls.writes.push(data); return { id: 'link', expiresAt: data.expiresAt }; },
      findMany: async ({ select }) => { assert.equal(select.tokenHash, undefined); return []; },
      updateMany: async ({ where }) => { assert.equal(where.fileId, 'f1'); return { count: 1 }; }
    },
    user: { findUnique: async () => ({ status: 'ACTIVE' }), findMany: async () => [] },
    folder: { findUnique: async () => ({ parentId: null, isDeleted: false }) },
    auditLog: { create: async ({ data }) => { calls.audits.push(data); } },
    $transaction: async (fn) => fn(db)
  };
  const service = new RepositoryService(db, {}, {}, {}, { openReadStream: async () => { calls.reads++; return 'stream'; } });
  return { service, db, file, link, calls };
}
test('public download works without a user and audits without the bearer token', async () => {
  const f = fixture();
  assert.equal((await f.service.preparePublicDownload(token)).stream, 'stream');
  assert.equal(f.calls.reads, 1);
  assert.equal(JSON.stringify(f.calls.audits).includes(token), false);
});
for (const [name, change] of [
  ['revoked', f => { f.link.revokedAt = new Date(); }],
  ['expired link', f => { f.link.expiresAt = new Date(0); }],
  ['deleted file', f => { f.file.isDeleted = true; }],
  ['expired file', f => { f.file.expiresAt = new Date(0); }],
  ['new file version', f => { f.file.currentVersion.id = 'v2'; }],
  ['infected file', f => { f.file.currentVersion.scanStatus = 'INFECTED'; }],
  ['pending scan', f => { f.file.currentVersion.scanStatus = 'PENDING'; }],
  ['missing version', f => { f.file.currentVersion = null; }],
  ['deleted parent folder', f => { f.db.folder.findUnique = async () => ({ isDeleted: true }); }],
  ['suspended link creator', f => { f.db.user.findUnique = async () => ({ status: 'SUSPENDED' }); }],
  ['unknown token', f => { f.db.publicFileLink.findUnique = async () => null; }]
]) test(`blocks ${name} before opening storage`, async () => {
  const f = fixture(); change(f);
  await assert.rejects(() => f.service.preparePublicDownload(token), { status: 404 });
  assert.equal(f.calls.reads, 0);
});
test('rejects malformed tokens', async () => {
  await assert.rejects(() => fixture().service.preparePublicDownload('../file'), { status: 404 });
});
test('creates high entropy tokens, stores only hashes, and supplies default expiry', async () => {
  const f = fixture();
  const result = await f.service.createPublicFileLink('f1', actor);
  const raw = result.path.split('/').pop();
  assert.match(raw, /^[a-f0-9]{64}$/);
  assert.equal(f.calls.writes[0].tokenHash, createHash('sha256').update(raw).digest('hex'));
  assert.ok(result.expiresAt > new Date(Date.now() + 6 * 86400000));
  assert.equal(JSON.stringify(f.calls.audits).includes(raw), false);
});
test('non-owner cannot create, list, revoke or enumerate recipients', async () => {
  const f = fixture(); const outsider = { ...actor, id: 'other' };
  for (const run of [
    () => f.service.createPublicFileLink('f1', outsider),
    () => f.service.listPublicFileLinks('f1', outsider),
    () => f.service.revokePublicFileLink('f1', 'link', outsider),
    () => f.service.listShareRecipients('f1', outsider)
  ]) await assert.rejects(run);
  assert.equal(f.calls.writes.length, 0);
});
test('rejects invalid and past expiry', async () => {
  for (const value of ['bad', '', 123, '2000-01-01'])
    await assert.rejects(() => fixture().service.createPublicFileLink('f1', actor, value), { status: 400 });
});
test('refuses public links for files awaiting scan', async () => {
  const f = fixture(); f.file.currentVersion.scanStatus = 'PENDING';
  await assert.rejects(() => f.service.createPublicFileLink('f1', actor), { status: 409 });
});
test('owner can revoke a link and listing never selects token hashes', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.revokePublicFileLink('f1', 'link', actor), { revoked: true });
  assert.deepEqual(await f.service.listPublicFileLinks('f1', actor), { data: [] });
});

test('teammate sharing grants selected permissions with expiry', async () => {
  const f = fixture(); const grants = [];
  f.db.user.findMany = async () => [{ id: 'teammate', fullName: 'Team member', email: 'team@example.test' }];
  f.db.accessControlEntry = { upsert: async ({ create }) => grants.push(create) };
  f.service.notifyFileShareCreated = async () => {};
  f.service.listFileShares = async () => ({ data: grants });
  const expiry = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await f.service.shareFile({ fileId: 'f1', actorUser: actor, userIds: ['teammate', 'teammate'], permissionLevel: 'DOWNLOAD', expiresAt: expiry });
  assert.deepEqual(grants.map(row => row.permissionKey), ['file.read', 'file.preview', 'file.download']);
  assert.ok(grants.every(row => row.subjectId === 'teammate' && row.resourceId === 'f1' && row.expiresAt.toISOString() === `${expiry}T23:59:59.999Z`));
});

test('file owner can select teammates without Users administration access', async () => {
  const f = fixture();
  f.db.user.findMany = async ({ where, select }) => {
    assert.deepEqual(where, { status: 'ACTIVE', id: { not: 'owner' } });
    assert.equal(select.passwordHash, undefined);
    return [{ id: 'teammate', fullName: 'Team member' }];
  };
  assert.equal((await f.service.listShareRecipients('f1', actor)).data[0].id, 'teammate');
});

test('temporary sharing override permits creation and shared download before or after unsuccessful scanning', async () => {
  const previous = process.env.SHARING_REQUIRE_CLEAN_SCAN;
  process.env.SHARING_REQUIRE_CLEAN_SCAN = 'false';
  try {
    for (const status of ['PENDING', 'SCANNING', 'FAILED', 'INFECTED']) {
      const f = fixture(); f.file.currentVersion.scanStatus = status;
      assert.ok((await f.service.createPublicFileLink('f1', actor)).path);
      assert.equal((await f.service.preparePublicDownload(token)).stream, 'stream');
    }
  } finally {
    if (previous === undefined) delete process.env.SHARING_REQUIRE_CLEAN_SCAN; else process.env.SHARING_REQUIRE_CLEAN_SCAN = previous;
  }
});
test('sharing override retains revocation, expiry, deletion and version checks', async () => {
  const previous = process.env.SHARING_REQUIRE_CLEAN_SCAN;
  process.env.SHARING_REQUIRE_CLEAN_SCAN = 'false';
  try {
    for (const change of [
      f => { f.link.revokedAt = new Date(); }, f => { f.link.expiresAt = new Date(0); },
      f => { f.file.isDeleted = true; }, f => { f.file.currentVersion.id = 'new-version'; }
    ]) {
      const f = fixture(); f.file.currentVersion.scanStatus = 'FAILED'; change(f);
      await assert.rejects(() => f.service.preparePublicDownload(token), { status: 404 });
      assert.equal(f.calls.reads, 0);
    }
  } finally {
    if (previous === undefined) delete process.env.SHARING_REQUIRE_CLEAN_SCAN; else process.env.SHARING_REQUIRE_CLEAN_SCAN = previous;
  }
});
