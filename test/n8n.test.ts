import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveKitTokenThroughN8n, createLiveRoomThroughN8n, createPaymentThroughN8n, postTransactionalEmailThroughN8n } from '../n8n.ts';

test('integração de cobrança via n8n envia payload mínimo e falha fechada', async t => {
  const old = { url: process.env.N8N_PAYMENT_WEBHOOK_URL, token: process.env.N8N_WEBHOOK_TOKEN, fetch: global.fetch };
  t.after(() => { if (old.url === undefined) delete process.env.N8N_PAYMENT_WEBHOOK_URL; else process.env.N8N_PAYMENT_WEBHOOK_URL = old.url; if (old.token === undefined) delete process.env.N8N_WEBHOOK_TOKEN; else process.env.N8N_WEBHOOK_TOKEN = old.token; global.fetch = old.fetch; });
  delete process.env.N8N_PAYMENT_WEBHOOK_URL;
  delete process.env.N8N_WEBHOOK_TOKEN;
  await assert.rejects(createPaymentThroughN8n({ title: 'Teste', centavos: 100 }), error => error.statusCode === 503);
  process.env.N8N_PAYMENT_WEBHOOK_URL = 'https://n8n.example.test/webhook/avila-os-cobranca';
  process.env.N8N_WEBHOOK_TOKEN = 'test-token';
  let called;
  global.fetch = async (url, options) => { called = { url, options }; return Response.json({ ok: true, id: 'pref-1', link: 'https://checkout.example.test/pref-1' }); };
  const result = await createPaymentThroughN8n({ title: ' Curso ', centavos: 1234, reference: 'ref-1', email: 'USER@EXAMPLE.COM' });
  assert.equal(result.id, 'pref-1');
  assert.equal(called.url, process.env.N8N_PAYMENT_WEBHOOK_URL);
  assert.equal(called.options.headers['x-avila-webhook-token'], 'test-token');
  assert.deepEqual(JSON.parse(called.options.body), { titulo: 'Curso', centavos: 1234, referencia: 'ref-1', email: 'user@example.com' });
});

test('integração de sala ao vivo via n8n falha fechada e normaliza agenda', async t => {
  const old = { url: process.env.N8N_LIVE_ROOM_WEBHOOK_URL, token: process.env.N8N_WEBHOOK_TOKEN, fetch: global.fetch };
  t.after(() => { if (old.url === undefined) delete process.env.N8N_LIVE_ROOM_WEBHOOK_URL; else process.env.N8N_LIVE_ROOM_WEBHOOK_URL = old.url; if (old.token === undefined) delete process.env.N8N_WEBHOOK_TOKEN; else process.env.N8N_WEBHOOK_TOKEN = old.token; global.fetch = old.fetch; });
  delete process.env.N8N_LIVE_ROOM_WEBHOOK_URL;
  process.env.N8N_WEBHOOK_TOKEN = 'test-token';
  await assert.rejects(createLiveRoomThroughN8n({ title: 'Mentoria', startsAt: Date.now(), sessionId: 'session-1' }), error => error.statusCode === 503);
  process.env.N8N_LIVE_ROOM_WEBHOOK_URL = 'https://n8n.example.test/webhook/academy-live-room';
  let called;
  global.fetch = async (url, options) => { called = { url, options }; const body = JSON.parse(options.body); return Response.json(body.acao === 'create-token' ? { ok: true, token: 'token-1' } : { ok: true, url: 'https://meet.example.test/room-1' }); };
  const result = await createLiveRoomThroughN8n({ title: ' Mentoria ', startsAt: 1700000000000, endsAt: 1700003600000, sessionId: 'session-1', tenant: 'abraao', reference: 'session-1' });
  assert.equal(result.url, 'https://meet.example.test/room-1');
  assert.equal(called.options.headers['x-avila-webhook-token'], 'test-token');
  assert.deepEqual(JSON.parse(called.options.body), { provedor: 'livekit', acao: 'create-room', titulo: 'Mentoria', inicio: '2023-11-14T22:13:20.000Z', fim: '2023-11-14T23:13:20.000Z', referencia: 'session-1', sessaoId: 'session-1', academia: 'abraao', participante: '', papel: 'student' });
  await createLiveKitTokenThroughN8n({ title: 'Mentoria', startsAt: 1700000000000, sessionId: 'session-1', tenant: 'abraao', subject: 'student', role: 'student' });
  assert.equal(JSON.parse(called.options.body).acao, 'create-token');
  global.fetch = async () => Response.json({ ok: true });
  await assert.rejects(createLiveKitTokenThroughN8n({ title: 'Mentoria', sessionId: 'session-1', subject: 'student' }), error => error.statusCode === 502);
  await assert.rejects(createLiveRoomThroughN8n({ title: 'Mentoria', sessionId: 'session-1' }), error => error.statusCode === 502);
});

test('workflow unificado do n8n recebe e-mail transacional com autenticação própria', async t => {
  const old = { url: process.env.N8N_EMAIL_WEBHOOK_URL, token: process.env.N8N_EMAIL_WEBHOOK_TOKEN, fetch: global.fetch };
  t.after(() => { if (old.url === undefined) delete process.env.N8N_EMAIL_WEBHOOK_URL; else process.env.N8N_EMAIL_WEBHOOK_URL = old.url; if (old.token === undefined) delete process.env.N8N_EMAIL_WEBHOOK_TOKEN; else process.env.N8N_EMAIL_WEBHOOK_TOKEN = old.token; global.fetch = old.fetch; });
  process.env.N8N_EMAIL_WEBHOOK_URL = 'https://n8n.example.test/webhook/academy-email-v4';
  process.env.N8N_EMAIL_WEBHOOK_TOKEN = 'email-token';
  let called;
  global.fetch = async (url, options) => { called = { url, options }; return Response.json({ sent: true }); };
  const result = await postTransactionalEmailThroughN8n({ to: 'student@example.com', subject: 'Aula', text: 'Sua aula começa agora.', html: '<p>Sua aula começa agora.</p>' });
  assert.deepEqual(result, { sent: true });
  assert.equal(called.url, process.env.N8N_EMAIL_WEBHOOK_URL);
  assert.equal(called.options.headers.Authorization, 'Bearer email-token');
  assert.deepEqual(JSON.parse(called.options.body), { to: 'student@example.com', subject: 'Aula', text: 'Sua aula começa agora.', html: '<p>Sua aula começa agora.</p>' });
});
