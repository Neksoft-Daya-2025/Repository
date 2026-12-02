import assert from "node:assert/strict";

const base = process.env.API_BASE ?? "http://localhost:4000/api/v1";
let token;
let fileId;
async function request(path, init = {}, expected = 200) {
  const response = await fetch(`${base}${path}`, { ...init, headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init.headers
  } });
  assert.equal(response.status, expected, `${init.method ?? 'GET'} ${path.replace(/\/public\/files\/.*/, '/public/files/[token]')}: ${response.status}`);
  return response.json();
}
try {
  const login = await request('/auth/login', { method: 'POST', body: JSON.stringify({
    email: process.env.SMOKE_EMAIL ?? 'admin@company.com', password: process.env.SMOKE_PASSWORD ?? 'Admin@12345'
  }) }, 201);
  token = login.accessToken;
  const roots = await request('/folders');
  const content = `Public link smoke ${Date.now()}`;
  const form = new FormData();
  form.append('folderId', roots.data[0].id);
  form.append('classification', 'INTERNAL');
  form.append('file', new Blob([content], { type: 'text/plain' }), `sharing-smoke-${Date.now()}.txt`);
  const uploaded = await request('/files/upload', { method: 'POST', body: form }, 201);
  fileId = uploaded.id;
  let clean = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const file = await request(`/files/${fileId}`);
    if (file.currentVersion?.scanStatus === 'CLEAN') { clean = true; break; }
    if (['FAILED', 'INFECTED'].includes(file.currentVersion?.scanStatus)) throw new Error('Scan failed');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(clean, 'Antivirus completes');
  const link = await request(`/files/${fileId}/public-links`, { method: 'POST', body: '{}' }, 201);
  const publicResponse = await fetch(`${base}${link.path}`); // Deliberately no authentication.
  assert.equal(publicResponse.status, 200);
  assert.equal(await publicResponse.text(), content);
  assert.equal(publicResponse.headers.get('cache-control'), 'no-store');
  assert.match(publicResponse.headers.get('content-disposition'), /^attachment;/);
  const listed = await request(`/files/${fileId}/public-links`);
  assert.equal(listed.data.some(row => row.id === link.id), true);
  assert.equal(JSON.stringify(listed).includes(link.path.split('/').pop()), false);
  const recipients = await request(`/files/${fileId}/share-recipients`);
  if (recipients.data[0]) {
    const shares = await request(`/files/${fileId}/shares`, { method: 'POST', body: JSON.stringify({ userIds: [recipients.data[0].id], permissionLevel: 'DOWNLOAD' }) }, 201);
    assert.ok(shares.data.some(entry => entry.user.id === recipients.data[0].id));
    await request(`/files/${fileId}/shares/users/${recipients.data[0].id}`, { method: 'DELETE' });
    console.log('PASS: teammate share and revoke');
  } else console.log('SKIP: no teammate account exists');
  await request(`/files/${fileId}/public-links/${link.id}`, { method: 'DELETE' });
  const revoked = await fetch(`${base}${link.path}`);
  assert.equal(revoked.status, 404);
  const noAuth = await fetch(`${base}/files/${fileId}/public-links`);
  assert.equal(noAuth.status, 401);
  console.log('PASS: upload, antivirus, anonymous download, list, revoke, authentication boundary');
} finally {
  if (fileId && token) {
    await request(`/files/${fileId}`, { method: 'DELETE' });
    await request(`/files/${fileId}/permanent`, { method: 'DELETE' });
  }
}
