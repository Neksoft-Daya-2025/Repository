const path = require('node:path');
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../apps/backend/tsconfig.json');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RepositoryService } = require('../apps/backend/src/modules/repository/repository.service');
const actor = { id: 'admin', roles: ['SUPER_ADMIN'], email: 'admin@example.test' };
const future = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
function fixture() {
  const writes = [], audits = [], uploads = [];
  const file = { id: 'mark', folderId: 'system-trademark-repository', originalName: 'registration.pdf', isDeleted: false, expiresAt: null };
  const db = {
    folder: { findUnique: async () => ({ id: 'system-trademark-repository' }), upsert: async ({ create }) => ({ ...create }) },
    repositoryFile: { findUnique: async () => file, update: async ({ data }) => { writes.push(data); return { ...file, ...data }; } },
    auditLog: { create: async ({ data }) => audits.push(data) },
    $transaction: async (fn) => fn(db)
  };
  const rbac = { assertResourceAccess: async () => {} };
  const service = new RepositoryService(db, {}, {}, rbac, {});
  service.upload = async (...args) => { uploads.push(args); return { id: 'uploaded' }; };
  return { service, db, rbac, file, writes, audits, uploads };
}
test('Trademark upload preserves the file type and forwards required expiry to scanned repository upload', async () => {
  const f = fixture(); const file = { filename: 'evidence.odt' };
  await f.service.uploadTrademark(file, future, 'Renewal evidence', actor);
  assert.equal(f.uploads[0][0], file);
  assert.deepEqual(f.uploads[0][1], { folderId: 'system-trademark-repository', expiresAt: future, description: 'Renewal evidence' });
});
test('expiry is mandatory and rejects malformed, impossible or past dates before upload', async () => {
  for (const value of ['', ' ', 'wrong', '2030-02-31', '2030-13-01', '2030-01-01T12:00:00Z', '2000-01-01']) {
    const f = fixture();
    await assert.rejects(() => f.service.uploadTrademark({}, value, undefined, actor), { status: 400 });
    assert.equal(f.uploads.length, 0);
  }
});
test('administrator initializes a stable root once; regular users cannot initialize it', async () => {
  const f = fixture(); f.db.folder.findUnique = async () => null;
  await f.service.uploadTrademark({}, future, undefined, actor);
  assert.equal(f.uploads[0][1].folderId, 'system-trademark-repository');
  await assert.rejects(() => f.service.uploadTrademark({}, future, undefined, { ...actor, roles: ['EMPLOYEE'] }), { status: 403 });
});
test('listing is scoped to Trademark and reuses repository access checks and pagination', async () => {
  const f = fixture();
  f.service.searchFiles = async (input) => { assert.deepEqual(input, { user: actor, q: 'certificate', page: 2, pageSize: 25, folderId: 'system-trademark-repository' }); return { data: [] }; };
  await f.service.listTrademarks(actor, 'certificate', 2);
});
test('missing Trademark root returns an empty list without creating data', async () => {
  const f = fixture(); f.db.folder.findUnique = async () => null;
  assert.deepEqual((await f.service.listTrademarks(actor)).data, []);
});
test('expiry editing is audited and keeps the selected calendar date', async () => {
  const f = fixture();
  const result = await f.service.updateTrademarkExpiry('mark', future, actor);
  assert.equal(result.expiresAt.toISOString(), future + 'T23:59:59.999Z');
  assert.equal(f.audits[0].action, 'FILE_UPDATED');
  assert.equal(f.audits[0].newValueJson.section, 'trademark');
});
test('expiry endpoint cannot modify unrelated or deleted files', async () => {
  for (const change of [file => { file.folderId = 'finance'; }, file => { file.isDeleted = true; }]) {
    const f = fixture(); change(f.file);
    await assert.rejects(() => f.service.updateTrademarkExpiry('mark', future, actor), { status: 404 });
    assert.equal(f.writes.length, 0);
  }
});
test('expiry changes require existing file update permission', async () => {
  const f = fixture(); f.rbac.assertResourceAccess = async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };
  await assert.rejects(() => f.service.updateTrademarkExpiry('mark', future, actor), { status: 403 });
  assert.equal(f.writes.length, 0);
});
test('generic repository upload cannot bypass mandatory Trademark expiry', async () => {
  const f = fixture();
  await assert.rejects(() => RepositoryService.prototype.upload.call(f.service,
    { filename: 'certificate.pdf' }, { folderId: 'system-trademark-repository' }, actor), { status: 400 });
});
