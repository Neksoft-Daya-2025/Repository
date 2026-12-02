const path = require('node:path');
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../apps/backend/tsconfig.json');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RepositoryService } = require('../apps/backend/src/modules/repository/repository.service');

const actor = { id: 'admin', roles: ['SUPER_ADMIN'], email: 'admin@example.test' };
function fixture(parent = null) {
  const writes = [];
  const db = {
    department: { findUnique: async () => ({ id: 'finance' }) },
    folder: {
      findUnique: async () => parent,
      create: async ({ data }) => { writes.push(data); return { id: 'created', ...data }; },
      findMany: async () => []
    },
    auditLog: { create: async () => {} }
  };
  const service = new RepositoryService(db, {}, {}, { assertResourceAccess: async () => {}, canAccessResource: async ({ resourceId }) => resourceId !== 'hidden' }, {});
  return { service, db, writes };
}
test('creates a main folder tied to the department', async () => {
  const f = fixture();
  await f.service.createFolder({ name: 'Finance', departmentId: 'finance', actorUser: actor });
  assert.equal(f.writes[0].departmentId, 'finance');
  assert.equal(f.writes[0].parentId, undefined);
});
test('nested folders inherit department and full path from their parent', async () => {
  const f = fixture({ id: 'invoices', departmentId: 'finance', pathCache: 'Finance/2026/Invoices' });
  await f.service.createFolder({ name: 'December', parentId: 'invoices', actorUser: actor });
  assert.equal(f.writes[0].departmentId, 'finance');
  assert.equal(f.writes[0].parentId, 'invoices');
  assert.equal(f.writes[0].pathCache, 'Finance/2026/Invoices/December');
});
test('rejects cross-department child assignment without creating anything', async () => {
  const f = fixture({ id: 'root', departmentId: 'finance' });
  await assert.rejects(() => f.service.createFolder({ name: 'Wrong', parentId: 'root', departmentId: 'hr', actorUser: actor }), { status: 400 });
  assert.equal(f.writes.length, 0);
});
test('cannot create a subfolder under a deleted parent', async () => {
  const f = fixture({ id: 'root', departmentId: 'finance', isDeleted: true });
  await assert.rejects(() => f.service.createFolder({ name: 'Child', parentId: 'root', actorUser: actor }), { status: 404 });
});
test('department tree uses department filter and removes inaccessible folders', async () => {
  const f = fixture();
  f.db.folder.findMany = async ({ where }) => {
    assert.deepEqual(where, { departmentId: 'finance', isDeleted: false });
    return [
      { id: 'root', parentId: null, name: 'Finance', departmentId: 'finance' },
      { id: 'child', parentId: 'root', name: '2026', departmentId: 'finance' },
      { id: 'hidden', parentId: 'child', name: 'Private', departmentId: 'finance' }
    ];
  };
  const result = await f.service.listDepartmentFolders('finance', actor);
  assert.deepEqual(result.data.map(folder => [folder.id, folder.parentId]), [['root', null], ['child', 'root']]);
});
test('unknown department returns 404', async () => {
  const f = fixture(); f.db.department.findUnique = async () => null;
  await assert.rejects(() => f.service.listDepartmentFolders('missing', actor), { status: 404 });
});
