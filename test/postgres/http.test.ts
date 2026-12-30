import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PostgresDatabase } from '../../persistence/postgres.ts';
import { FileObjects } from '../../persistence/objects.ts';
import { PostgresCatalog } from '../../postgres-catalog.ts';

function request(url, method, payload, extraHeaders = {}) {
  const req = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
  req.url = url;
  req.method = method;
  req.headers = { host: 'localhost:3000', origin: 'http://localhost:3000', ...extraHeaders };
  return req;
}

async function call(catalog, req, tenant, role = 'producer') {
  let status;
  let data = '';
  const res = {
    headersSent: false,
    writeHead(code) { status = code; this.headersSent = true; return this; },
    end(value = '') { data += Buffer.isBuffer(value) ? value.toString() : String(value); }
  };
  await catalog.handle(req, res, tenant, 'producer-http-test', role);
  return { status, body: data ? JSON.parse(data) : null };
}

test('adapter PostgreSQL expõe cursos pelo contrato HTTP', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const objectsDirectory = await mkdtemp(`${tmpdir()}\\academy-http-`);
  const objects = new FileObjects(objectsDirectory);
  const catalog = new PostgresCatalog(database, objects);
  const tenant = `http-${randomUUID().slice(0, 8)}`;
  t.after(async () => {
    await database.transaction(tenant, async connection => {
      await connection.query('DELETE FROM payment_events');
      await connection.query('DELETE FROM live_sessions');
      await connection.query('DELETE FROM cohort_members');
      await connection.query('DELETE FROM cohorts');
      await connection.query('DELETE FROM courses');
      await connection.query('DELETE FROM academies');
    });
    await catalog.close();
    await rm(objectsDirectory, { recursive: true, force: true });
  });
  await database.transaction(tenant, connection => connection.query(
    'INSERT INTO academies(id,name) VALUES($1,$2)', [tenant, tenant]
  ));
  const created = await call(catalog, request('/api/courses', 'POST', { title: 'Curso HTTP', description: 'Teste' }), tenant);
  assert.equal(created.status, 201);
  assert.equal(created.body.title, 'Curso HTTP');
  const listed = await call(catalog, request('/api/courses', 'GET'), tenant);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.map(row => row.title), ['Curso HTTP']);
  assert.equal((await call(catalog, request('/api/admin/brand', 'GET'), tenant)).body.name, tenant);
  const brand = await call(catalog, request('/api/admin/brand', 'PATCH', { name: 'Marca HTTP', color: '#123abc' }), tenant);
  assert.equal(brand.status, 200);
  assert.deepEqual(brand.body, { name: 'Marca HTTP', color: '#123abc', logo_url: '', favicon_url: '', email_from_name: '', email_reply_to: '', email_footer: '', template: 'grid', theme: 'dark' });
  assert.equal((await catalog.setTemplate(tenant, 'list')).template, 'list');
  assert.equal((await catalog.brand(tenant)).template, 'list');
  const cohort = await call(catalog, request('/api/cohorts', 'POST', { courseId: created.body.id, name: 'Turma HTTP', startsAt: Date.now() }), tenant);
  assert.equal(cohort.status, 201);
  assert.equal((await call(catalog, request(`/api/cohorts/${cohort.body.id}/members`, 'POST', { subject: 'student-http' }), tenant)).status, 200);
  const session = await call(catalog, request(`/api/cohorts/${cohort.body.id}/sessions`, 'POST', { startsAt: Date.now() }), tenant);
  assert.equal(session.status, 201);
  assert.equal((await call(catalog, request(`/api/cohorts/${cohort.body.id}/members`, 'GET'), tenant)).body[0].subject, 'student-http');
  assert.equal((await call(catalog, request(`/api/cohorts/${cohort.body.id}/sessions`, 'GET'), tenant)).body[0].id, session.body.id);
  const previousSecret = process.env.PAYMENTS_WEBHOOK_SECRET;
  process.env.PAYMENTS_WEBHOOK_SECRET = 'postgres-webhook-test';
  const payment = { provider: 'test', externalId: `event-${randomUUID()}`, eventType: 'payment', payload: { amount: 1 } };
  const raw = JSON.stringify(payment);
  const rejected = await call(catalog, request('/api/webhooks/payments', 'POST', payment, { 'x-academy-signature': 'bad' }), tenant);
  assert.equal(rejected.status, 401);
  const signature = createHmac('sha256', process.env.PAYMENTS_WEBHOOK_SECRET).update(raw).digest('hex');
  const accepted = await call(catalog, request('/api/webhooks/payments', 'POST', payment, { 'x-academy-signature': signature }), tenant);
  assert.equal(accepted.status, 202);
  if (previousSecret === undefined) delete process.env.PAYMENTS_WEBHOOK_SECRET; else process.env.PAYMENTS_WEBHOOK_SECRET = previousSecret;
});
