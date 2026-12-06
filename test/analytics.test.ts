import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { evaluate, type FunnelEvent, type FunnelStep } from '../analytics/funnel.ts';
import { openStore, InvalidPayload } from '../analytics/store.ts';
import { analytics, resolveRange } from '../analytics/queries.ts';
import { analyticsServer } from '../analytics/server.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ORIGIN = 'http://abraao.localhost:3000';

function temporary(t: any) {
  const directory = mkdtempSync(join(tmpdir(), 'analytics-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fixture(t: any) {
  const store = openStore(temporary(t));
  t.after(() => store.close());
  store.createProject('abraao', 'Academia do Abraão');
  const browser = store.client(store.createClient('abraao', 'Site', 'browser', [ORIGIN]).id)!;
  const created = store.createClient('abraao', 'Servidor', 'server');
  const server = store.client(created.id)!;
  return { store, browser, server, secret: created.secret! };
}

const step = (event: string, where: FunnelStep['where'] = []): FunnelStep => ({ event, where });
const at = (name: string, t: number, properties: Record<string, unknown> = {}, path: string | null = null): FunnelEvent => ({ name, t, properties, path });

test('funil exige ordem, horário crescente e janela a partir do início da cadeia', () => {
  const steps = [step('a'), step('b'), step('c')];
  assert.equal(evaluate(steps, [at('a', 0), at('b', 10), at('c', 20)], 100).level, 3);
  assert.equal(evaluate(steps, [at('b', 0), at('a', 10), at('c', 20)], 100).level, 1, 'b antes de a não conta');
  assert.equal(evaluate(steps, [at('a', 0), at('b', 10), at('c', 101)], 100).level, 2, 'c fora da janela');
  assert.equal(evaluate(steps, [at('a', 0), at('b', 0)], 100).level, 1, 'mesmo horário não avança');
  // Um início posterior permite concluir dentro da janela.
  const late = evaluate(steps, [at('a', 0), at('a', 90), at('b', 150), at('c', 180)], 100);
  assert.deepEqual(late, { level: 3, times: [90, 150, 180] });
});

test('um mesmo evento não preenche duas etapas e condições usam propriedades e caminho', () => {
  const repeated = [step('page_view'), step('page_view')];
  assert.equal(evaluate(repeated, [at('page_view', 1)], 100).level, 1);
  assert.equal(evaluate(repeated, [at('page_view', 1), at('page_view', 2)], 100).level, 2);
  const filtered = [step('page_view', [{ key: 'path', value: '/cursos' }]), step('checkout', [{ key: 'method', value: 'pix' }])];
  assert.equal(evaluate(filtered, [at('page_view', 1, {}, '/'), at('checkout', 2, { method: 'pix' })], 100).level, 0);
  assert.equal(evaluate(filtered, [at('page_view', 1, {}, '/cursos'), at('checkout', 2, { method: 'cartao' })], 100).level, 1);
  assert.equal(evaluate(filtered, [at('page_view', 1, {}, '/cursos'), at('checkout', 2, { method: 'pix' })], 100).level, 2);
});

test('cliente de navegador exige origem permitida e cliente de servidor exige segredo', t => {
  const { store, browser, server, secret } = fixture(t);
  assert.equal(store.authorize(browser, ORIGIN, undefined), true);
  assert.equal(store.authorize(browser, 'http://outra.example', undefined), false);
  assert.equal(store.authorize(browser, undefined, undefined), false);
  assert.equal(store.authorize(server, ORIGIN, undefined), false);
  assert.equal(store.authorize(server, undefined, 'errado'), false);
  assert.equal(store.authorize(server, undefined, secret), true);
  assert.equal(store.authorize(null, ORIGIN, undefined), false);
  const row = store.db.prepare('SELECT secret_hash FROM clients WHERE id=?').get(server.id) as any;
  assert.notEqual(row.secret_hash, secret, 'o segredo é guardado apenas como hash');
});

test('validação recusa nomes, propriedades e payloads inválidos sem gravar nada', t => {
  const { store, browser, server } = fixture(t);
  const ctx = { ip: '203.0.113.5', agent: CHROME, now: Date.UTC(2026, 11, 1, 12) };
  for (const message of [
    { type: 'track', payload: { name: '' } },
    { type: 'track', payload: { name: 'x'.repeat(81) } },
    { type: 'track', payload: { name: 'ok', properties: { nested: { a: 1 } } } },
    { type: 'track', payload: { name: 'ok', properties: { 'chave inválida': 1 } } },
    { type: 'track', payload: { name: 'ok', properties: Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['p' + i, i])) } },
    { type: 'identify', payload: { profileId: 'a', email: 'sem-arroba' } },
    { type: 'delete', payload: {} }
  ]) assert.throws(() => store.ingest(browser, message, ctx), InvalidPayload, JSON.stringify(message).slice(0, 60));
  assert.throws(() => store.ingest(server, { type: 'track', payload: { name: 'purchase' } }, ctx), /profileId obrigatório/);
  assert.equal((store.db.prepare('SELECT COUNT(*) AS n FROM events').get() as any).n, 0);
});

test('sessões expiram após 30 minutos e guardam origem, UTM e dispositivo sem armazenar o IP', t => {
  const { store, browser } = fixture(t);
  const start = Date.UTC(2026, 11, 1, 12);
  const ip = '198.51.100.23';
  const track = (minutes: number, path: string, extra: Record<string, unknown> = {}) =>
    store.ingest(browser, { type: 'track', payload: { name: 'page_view', properties: { __url: ORIGIN + path, ...extra } } }, { ip, agent: IPHONE, now: start + minutes * MINUTE });
  const first = track(0, '/cursos/drone?utm_source=newsletter&utm_campaign=dezembro', { __referrer: 'https://www.google.com/search?q=drone' }) as any;
  const second = track(29, '/cadastro', { __referrer: ORIGIN + '/cursos/drone' }) as any;
  const third = track(60, '/') as any;
  assert.equal(first.sessionId, second.sessionId);
  assert.notEqual(second.sessionId, third.sessionId);
  const session = store.db.prepare('SELECT * FROM sessions WHERE id=?').get(first.sessionId) as any;
  assert.equal(session.referrer_name, 'Google');
  assert.equal(session.referrer_type, 'busca');
  assert.equal(session.utm_source, 'newsletter');
  assert.equal(session.utm_campaign, 'dezembro');
  assert.equal(session.entry_path, '/cursos/drone');
  assert.equal(session.exit_path, '/cadastro');
  assert.equal(session.pageviews, 2);
  assert.equal(session.device, 'Celular');
  assert.equal(session.browser, 'Safari');
  assert.equal(session.os, 'iOS');
  assert.equal(session.ended_at - session.started_at, 29 * MINUTE);
  const third_session = store.db.prepare('SELECT referrer_name FROM sessions WHERE id=?').get(third.sessionId) as any;
  assert.equal(third_session.referrer_name, 'Direto');
  const dump = JSON.stringify(store.db.prepare('SELECT * FROM events').all()) + JSON.stringify(store.db.prepare('SELECT * FROM sessions').all());
  assert(!dump.includes(ip), 'o IP não pode ser persistido');
  assert.deepEqual(store.ingest(browser, { type: 'track', payload: { name: 'page_view' } }, { ip, agent: 'Googlebot/2.1', now: start }), { ignored: 'bot' });
});

test('identificação une a navegação anônima e eventos de servidor entram na sessão aberta', t => {
  const { store, browser, server } = fixture(t);
  const start = Date.UTC(2026, 11, 2, 15);
  const ctx = (minutes: number) => ({ ip: '192.0.2.10', agent: CHROME, now: start + minutes * MINUTE });
  store.ingest(browser, { type: 'track', payload: { name: 'page_view', properties: { __url: ORIGIN + '/cursos' } } }, ctx(0));
  store.ingest(browser, { type: 'track', payload: { name: 'course_viewed', properties: { course: 'drone' } } }, ctx(1));
  assert.equal((store.db.prepare('SELECT COUNT(*) AS n FROM profiles WHERE identified=0').get() as any).n, 1);
  store.ingest(browser, { type: 'identify', payload: { profileId: 'sub-ana', firstName: 'Ana', email: 'ana@example.com', properties: { cidade: 'Recife' } } }, ctx(2));
  const purchase = store.ingest(server, { type: 'track', payload: { name: 'purchase_completed', profileId: 'sub-ana', properties: { value: 497 } } }, ctx(5)) as any;
  const late = store.ingest(server, { type: 'track', payload: { name: 'refund_requested', profileId: 'sub-ana' } }, ctx(120)) as any;
  const events = store.db.prepare('SELECT name, profile_id, session_id, path FROM events ORDER BY created_at').all() as any[];
  assert.deepEqual(events.map(e => e.profile_id), ['sub-ana', 'sub-ana', 'sub-ana', 'sub-ana']);
  assert.equal(events[1].path, '/cursos', 'evento sem URL herda a página da sessão');
  assert.equal(purchase.sessionId, events[0].session_id);
  assert.equal(late.sessionId, null, 'evento de servidor não cria sessão');
  const profiles = store.db.prepare('SELECT id, identified, first_seen, properties FROM profiles').all() as any[];
  assert.equal(profiles.length, 1, 'o perfil anônimo é absorvido');
  assert.equal(profiles[0].first_seen, start);
  assert.deepEqual(JSON.parse(profiles[0].properties), { cidade: 'Recife' });
  const removed = store.deleteProfile('abraao', 'sub-ana');
  assert.deepEqual(removed, { events: 4, sessions: 1, profiles: 1 });
  assert.equal((store.db.prepare('SELECT COUNT(*) AS n FROM events').get() as any).n, 0);
});

test('período usa a meia-noite do fuso do projeto e o período anterior tem o mesmo tamanho', () => {
  const now = Date.UTC(2026, 11, 6, 2, 30); // 23:30 de 5/12 em São Paulo
  const range = resolveRange(new URLSearchParams('range=7d'), 'America/Sao_Paulo', now);
  assert.equal(new Date(range.to).toISOString(), '2026-12-06T03:00:00.000Z');
  assert.equal(new Date(range.from).toISOString(), '2026-11-29T03:00:00.000Z');
  assert.equal(range.buckets.length, 7);
  assert.equal(range.previous.from, range.from - 7 * 24 * HOUR);
  // Faltam 30 minutos para o fim do período: o anterior compara o mesmo trecho decorrido.
  assert.equal(range.previous.to - range.previous.from, range.to - range.from - 30 * MINUTE);
  const past = resolveRange(new URLSearchParams('range=custom&from=2026-11-01&to=2026-11-07'), 'America/Sao_Paulo', now);
  assert.equal(past.previous.to, past.from, 'período encerrado compara o anterior inteiro');
  assert.equal(resolveRange(new URLSearchParams('range=today'), 'America/Sao_Paulo', now).buckets.length, 24);
  assert.throws(() => resolveRange(new URLSearchParams('range=custom&from=2026-12-10&to=2026-12-01'), 'UTC', now), InvalidPayload);
});

test('visão geral, funil, filtros e perfis refletem os eventos coletados', t => {
  const { store, browser } = fixture(t);
  const read = analytics(store.db);
  const now = Date.UTC(2026, 11, 3, 18);
  const visit = (ip: string, agent: string, minutes: number, names: string[], profile?: string) => {
    names.forEach((name, index) => {
      const payload: any = { name, properties: name === 'page_view' ? { __url: ORIGIN + '/p' + index } : { step: index } };
      if (profile) payload.profileId = profile;
      store.ingest(browser, { type: 'track', payload }, { ip, agent, now: now - minutes * MINUTE + index * MINUTE });
    });
  };
  visit('10.0.0.1', CHROME, 120, ['page_view']);
  visit('10.0.0.2', IPHONE, 100, ['page_view', 'page_view', 'signup']);
  visit('10.0.0.3', IPHONE, 90, ['page_view', 'signup', 'purchase'], 'sub-bia');
  const range = resolveRange(new URLSearchParams('range=today'), 'America/Sao_Paulo', now);
  const overview = read.overview('abraao', range, {});
  assert.equal(overview.current.sessions, 3);
  assert.equal(overview.current.visitors, 3);
  assert.equal(overview.current.pageviews, 4);
  assert.equal(Math.round(overview.current.bounceRate), 67);
  assert.equal(overview.series.reduce((sum, point) => sum + point.sessions, 0), 3);
  assert.equal(read.overview('abraao', range, { device: 'Celular' }).current.sessions, 2);
  assert.equal(read.overview('abraao', range, { path: '/p1' }).current.pageviews, 1);
  const steps = JSON.stringify([{ event: 'page_view' }, { event: 'signup' }, { event: 'purchase' }]);
  const funnel = read.funnel('abraao', new URLSearchParams({ steps, window: '1' }), range);
  assert.deepEqual(funnel.steps.map(s => s.count), [3, 2, 1]);
  assert.equal(funnel.steps[1].dropoff, 1);
  assert.equal(funnel.steps[1].medianSeconds, 60, 'cadeia parte do page_view mais recente');
  assert.equal(funnel.steps[1].dropped.length, 1);
  assert.equal(funnel.steps[1].dropped[0].identified, 0);
  const filtered = read.events('abraao', new URLSearchParams('prop=step=2'), range);
  assert.deepEqual(filtered.rows.map(row => row.name), ['purchase', 'signup']);
  const identified = read.profiles('abraao', new URLSearchParams('kind=identified'));
  assert.equal(identified.total, 1);
  assert.equal(identified.rows[0].events, 3);
  assert.equal(read.profiles('abraao', new URLSearchParams('kind=anonymous')).total, 2);
  assert.throws(() => read.funnel('abraao', new URLSearchParams({ steps: '[{"event":"a"}]' }), range), /2 a 8 etapas/);
});

test('HTTP: coleta com CORS por origem, segredo do servidor e painel restrito a hosts locais', async t => {
  const directory = temporary(t);
  const server = analyticsServer({ directory, dashboardHosts: ['127.0.0.1'] });
  server.store.createProject('abraao', 'Academia do Abraão');
  const browser = server.store.createClient('abraao', 'Site', 'browser', [ORIGIN]);
  const backend = server.store.createClient('abraao', 'Servidor', 'server');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const send = (body: unknown, headers: Record<string, string>, client = browser.id) =>
    fetch(base + '/api/track?client=' + client, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': CHROME, ...headers }, body: JSON.stringify(body) });

  const preflight = await fetch(base + '/api/track?client=' + browser.id, { method: 'OPTIONS', headers: { Origin: ORIGIN } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await fetch(base + '/api/track?client=' + browser.id, { method: 'OPTIONS', headers: { Origin: 'http://evil.example' } })).status, 403);

  const accepted = await send({ type: 'track', payload: { name: 'page_view', properties: { __url: ORIGIN + '/' } } }, { Origin: ORIGIN });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await send({ type: 'track', payload: { name: 'page_view' } }, { Origin: 'http://evil.example' })).status, 401);
  assert.equal((await send({ type: 'track', payload: { name: '' } }, { Origin: ORIGIN })).status, 400);
  assert.equal((await send('x'.repeat(17000), { Origin: ORIGIN })).status, 400);
  assert.equal((await send({ type: 'track', payload: { name: 'purchase', profileId: 'sub-1' } }, {}, backend.id)).status, 401);
  assert.equal((await send({ type: 'track', payload: { name: 'purchase', profileId: 'sub-1' } }, { 'analytics-client-secret': backend.secret! }, backend.id)).status, 202);

  // fetch não permite trocar o Host; node:http simula um DNS rebinding.
  const withHost = (path: string, host: string) => new Promise<number | undefined>((resolve, reject) =>
    request({ host: '127.0.0.1', port: address.port, path, headers: { Host: host } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end());
  assert.equal(await withHost('/api/projects', 'evil.example'), 421);
  assert.equal(await withHost('/', 'evil.example:80'), 421);
  assert.equal(await withHost('/tracker.js', 'qualquer.example'), 200);
  const overview = await (await fetch(base + '/api/projects/abraao/overview?range=today')).json();
  assert.equal(overview.current.pageviews, 1);
  const events = await (await fetch(base + '/api/projects/abraao/events?range=today')).json();
  assert.deepEqual(events.rows.map((row: any) => row.name).sort(), ['page_view', 'purchase']);
  assert.equal((await fetch(base + '/api/projects/abraao/overview?range=forever')).status, 400);
  assert.equal((await fetch(base + '/api/projects/inexistente/overview')).status, 404);
  const page = await fetch(base + '/');
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
});
