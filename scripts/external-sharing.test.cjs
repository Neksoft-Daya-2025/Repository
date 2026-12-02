const path = require('node:path');
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../apps/backend/tsconfig.json');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RepositoryService } = require('../apps/backend/src/modules/repository/repository.service');
const actor = { id: 'owner', email: 'owner@example.test', roles: [] };
function fixture() {
  const calls = { created: 0, revoked: 0, emails: [], templates: [] };
  const file = { id: 'f1', createdById: 'owner', isDeleted: false, originalName: '<certificate>.pdf' };
  const db = {
    repositoryFile: { findUnique: async () => file },
    user: { findUnique: async () => ({ fullName: 'Owner <name>' }) },
    emailTemplate: { upsert: async (input) => { calls.templates.push(input); return { isEnabled: true }; } }
  };
  const queue = { assertReadyToSend: async () => {}, enqueue: async (input) => { calls.emails.push(input); return { deliveryLogId: 'queued' }; } };
  const service = new RepositoryService(db, queue, {}, {}, {});
  service.createPublicFileLink = async (fileId, user, expiry) => { calls.created++; assert.equal(fileId, 'f1'); assert.equal(user, actor); return { id: 'link1', path: '/public/files/' + 'a'.repeat(64), expiresAt: new Date(Date.now() + 86400000), createdAt: new Date() }; };
  service.revokePublicFileLink = async () => { calls.revoked++; };
  return { service, db, queue, calls, file };
}
test('external recipients need no user accounts and receive direct download links separately', async () => {
  const f = fixture();
  const response = await f.service.emailPublicFileLink('f1', actor, ['FIRST@example.test', 'second@example.test', 'first@example.test']);
  assert.deepEqual(response.queued, ['first@example.test', 'second@example.test']);
  assert.deepEqual(response.failed, []);
  assert.equal(f.calls.created, 1);
  assert.equal(f.calls.emails.length, 2);
  assert.match(f.calls.emails[0].variables.downloadUrl, /^https?:\/\/.*\/api\/v1\/public\/files\/[a-f0-9]{64}$/);
  assert.equal(f.calls.emails[0].variables.fileName, 'certificate.pdf');
  assert.equal(f.calls.emails[0].variables.senderName, 'Owner name');
  assert.equal(JSON.stringify(f.calls.emails[0].variables).includes('second@example.test'), false);
  assert.equal(f.calls.emails[0].variables.folderPath, undefined);
  assert.deepEqual(f.calls.templates[0].update, {}); // Preserve administrator-customized templates.
});
test('rejects missing, excessive, malformed and header-injection addresses before creating links', async () => {
  for (const value of [undefined, [], 'person@example.test', Array(11).fill('person@example.test'), ['not-an-email'], ['person@example.test\r\nBcc:other@example.test'], [1], ['.bad@example.test'], ['a..b@example.test']]) {
    const f = fixture();
    await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, value), { status: 400 });
    assert.equal(f.calls.created, 0); assert.equal(f.calls.emails.length, 0);
  }
});
test('only an authorized file owner or admin can send externally', async () => {
  const f = fixture(); f.file.createdById = 'someone-else';
  await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, ['person@example.test']));
  assert.equal(f.calls.created, 0); assert.equal(f.calls.templates.length, 0);
});
test('unconfigured SMTP blocks sending without creating a public link', async () => {
  const f = fixture(); f.queue.assertReadyToSend = async () => { throw new Error('Configure SMTP'); };
  await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, ['person@example.test']), /Configure SMTP/);
  assert.equal(f.calls.created, 0);
});
test('disabled email template blocks sending', async () => {
  const f = fixture(); f.db.emailTemplate.upsert = async () => ({ isEnabled: false });
  await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, ['person@example.test']), { status: 409 });
  assert.equal(f.calls.created, 0);
});
test('reuses public-link scan and expiry safeguards before queuing emails', async () => {
  const f = fixture(); f.service.createPublicFileLink = async () => { throw new Error('File must be clean and unexpired'); };
  await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, ['person@example.test']), /clean and unexpired/);
  assert.equal(f.calls.emails.length, 0);
});
test('partial queue failure reports exactly which recipients need retry', async () => {
  const f = fixture(); f.queue.enqueue = async ({ to }) => { if (to === 'failed@example.test') throw Error('Queue unavailable'); return {}; };
  const response = await f.service.emailPublicFileLink('f1', actor, ['ok@example.test', 'failed@example.test']);
  assert.deepEqual(response.queued, ['ok@example.test']); assert.deepEqual(response.failed, ['failed@example.test']);
  assert.equal(f.calls.revoked, 0);
});
test('when every enqueue fails the new public link is revoked', async () => {
  const f = fixture(); f.queue.enqueue = async () => { throw Error('Queue unavailable'); };
  await assert.rejects(() => f.service.emailPublicFileLink('f1', actor, ['person@example.test']), { status: 503 });
  assert.equal(f.calls.revoked, 1);
});
