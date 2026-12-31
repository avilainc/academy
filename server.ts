import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

import { catalog } from './catalog.ts';
import { authenticate } from './auth.ts';
import { PostgresDatabase } from './persistence/postgres.ts';
import { FileObjects, R2Objects } from './persistence/objects.ts';
import { PostgresCatalog } from './postgres-catalog.ts';
import { searchOidcDirectory } from './directory.ts';

const mediaTranscodeEnabled = process.env.MEDIA_TRANSCODE === 'true';
const ffmpegAvailable = !mediaTranscodeEnabled || spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const brands = new Map([
  ['localhost', { name: 'Academia do Abraão', color: '#195f52', template: process.env.ACADEMY_TEMPLATE_ABRAAO ?? 'grid' }],
  ['127.0.0.1', { name: 'Academia do Abraão', color: '#195f52', template: process.env.ACADEMY_TEMPLATE_ABRAAO ?? 'grid' }],
  ['abraao.localhost', { name: 'Academia do Abraão', color: '#195f52', template: process.env.ACADEMY_TEMPLATE_ABRAAO ?? 'grid' }],
  ['academy.avilaops.com', { name: 'Academia do Abraão', color: '#195f52', template: process.env.ACADEMY_TEMPLATE_ABRAAO ?? 'grid' }],
  ['demo.localhost', { name: 'Academia de demonstração', color: '#524a92', template: process.env.ACADEMY_TEMPLATE_DEMO ?? 'list' }]
]);
const assets = new Map([
  ['/professor', ['index.html', 'text/html']],
  ['/admin', ['admin.html', 'text/html']],
  ['/admin.js', ['admin.js', 'text/javascript']],
  ['/operations.js', ['operations.js', 'text/javascript']],
  ['/sales-access.js', ['sales-access.js', 'text/javascript']],
  ['/vendas', ['sales.html', 'text/html']],
  ['/sales.js', ['sales.js', 'text/javascript']],
  ['/training', ['training.html', 'text/html']],
  ['/training.js', ['training.js', 'text/javascript']],
  ['/aluno', ['student.html', 'text/html']],
  ['/student.js', ['student.js', 'text/javascript']],
  ['/landing', ['landing.html', 'text/html']],
  ['/', ['landing.html', 'text/html']],
  ['/courses.js', ['courses.js', 'text/javascript']],
  ['/upload.js', ['upload.js', 'text/javascript']],
  ['/sync.js', ['sync.js', 'text/javascript']],
  ['/studio.js', ['studio.js', 'text/javascript']],
  ['/composition.js', ['composition.js', 'text/javascript']],
  ['/storage.js', ['storage.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
]);
const protectedPages = new Map([
  ['/professor', new Set(['producer', 'admin'])],
  ['/aluno', new Set(['student', 'producer', 'admin'])],
  ['/training', new Set(['student', 'producer', 'admin'])],
  ['/admin', new Set(['admin'])],
  ['/vendas', new Set(['producer', 'admin'])]
]);
const templates = new Set(['grid', 'list']);

async function requestJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export function academyServer(options = {}) {
  const dataDirectory = options.directory ?? process.env.DATA_DIRECTORY ?? './data';
  const postgres = process.env.ACADEMY_STORAGE === 'postgres';
  const database = postgres ? new PostgresDatabase(process.env.DATABASE_URL) : null;
  const objects = postgres ? (process.env.R2_ENDPOINT
    ? new R2Objects({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET,
      accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY })
    : new FileObjects(options.objectsDirectory ?? process.env.OBJECTS_DIRECTORY ?? './data/objects'))
    : new FileObjects(options.objectsDirectory ?? process.env.OBJECTS_DIRECTORY ?? './data/objects');
  const store = postgres ? new PostgresCatalog(database, objects) : catalog(options.directory ?? process.env.DATA_DIRECTORY ?? './data');
  const server = createServer(async (req, res) => {
    const host = req.headers.host?.toLowerCase().split(':')[0] ?? '';
    let brand = brands.get(host);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let tenant = host === 'demo.localhost' ? 'demo' : 'abraao';
    if (postgres) {
      const resolved = await database.resolveDomain(host);
      if (resolved) {
        tenant = resolved.tenant;
        brand = { name: resolved.name, color: resolved.color, template: brand?.template ?? 'grid' };
      }
    } else {
      const resolved = store.resolveDomain?.(host);
      if (resolved) {
        tenant = resolved.tenant;
        brand = { name: resolved.name, color: resolved.color, template: brand?.template ?? 'grid' };
      }
    }
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && /^\/api\/brand-assets\/(logo|favicon)\/[a-f0-9]{64}\.(png|jpe?g|webp|ico)$/.test(pathname)) {
      try {
        const match = pathname.match(/^\/api\/brand-assets\/(logo|favicon)\/([a-f0-9]{64})\.(png|jpe?g|webp|ico)$/);
        const persisted = await store.brand?.(tenant);
        const field = match[1] === 'logo' ? 'logo_url' : 'favicon_url';
        const configured = persisted?.[field] ?? '';
        if (new URL(configured, 'http://localhost').pathname !== pathname) { res.writeHead(404).end(); return; }
        const extension = match[3].toLowerCase();
        const data = await objects.get(`${tenant}/brand/${match[1]}-${match[2]}`);
        const contentType = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : extension === 'ico' ? 'image/x-icon' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': data.length }).end(data);
      } catch { res.writeHead(404).end(); }
      return;
    }
    if (pathname === '/api/domain-allow' && req.method === 'GET') {
      const candidate = new URL(req.url ?? '/', 'http://localhost').searchParams.get('domain')?.trim().toLowerCase() ?? '';
      const allowed = /^[a-z0-9][a-z0-9.-]{0,251}$/.test(candidate) && !candidate.includes('..') && !candidate.endsWith('.')
        ? (postgres ? await database.resolveDomain(candidate) : store.resolveDomain?.(candidate))
        : null;
      res.writeHead(allowed ? 200 : 404, { 'Content-Length': '0', 'Cache-Control': 'no-store' }).end(); return;
    }
    if (!brand) { res.writeHead(421).end(); return; }
    if (req.url === '/healthz' && req.method === 'GET') {
      const databaseOk = postgres ? await database.health() : true;
      const body = { ok: databaseOk, storage: postgres ? 'postgres' : 'sqlite', database: databaseOk,
        r2: Boolean(process.env.R2_ENDPOINT && process.env.R2_BUCKET && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY),
        oidc: Boolean(process.env.PUBLIC_ORIGIN && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET),
        emailProvider: Boolean(process.env.EMAIL_PROVIDER_URL && process.env.EMAIL_PROVIDER_TOKEN),
        paymentWebhook: Boolean(process.env.PAYMENTS_WEBHOOK_SECRET),
        mercadopagoWebhook: Boolean(process.env.MERCADOPAGO_WEBHOOK_SECRET),
        n8nEmail: Boolean(process.env.N8N_EMAIL_WEBHOOK_URL && process.env.N8N_EMAIL_WEBHOOK_TOKEN),
        mediaAsyncProcessing: process.env.MEDIA_ASYNC_PROCESSING === 'true',
        mediaTranscode: ffmpegAvailable,
        n8nPayments: Boolean(process.env.N8N_PAYMENT_WEBHOOK_URL && process.env.N8N_WEBHOOK_TOKEN),
        n8nLiveRoom: Boolean(process.env.N8N_LIVE_ROOM_WEBHOOK_URL && process.env.N8N_WEBHOOK_TOKEN), template: brand.template };
      res.writeHead(databaseOk ? 200 : 503, {'Content-Type':'application/json'}).end(JSON.stringify(body)); return;
    }
    if (pathname.startsWith('/api/internal/')) {
      const configured = String(process.env.ACADEMY_INTERNAL_TOKEN ?? process.env.N8N_WEBHOOK_TOKEN ?? '');
      const supplied = String(req.headers['x-academy-internal-token'] ?? '');
      if (!configured) { res.writeHead(503, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Integração interna não configurada.'})); return; }
      if (supplied !== configured) { res.writeHead(401, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Token interno inválido.'})); return; }
      try {
        const data = req.method === 'GET' ? {} : await requestJson(req);
        if (pathname === '/api/internal/billing/due' && req.method === 'GET') {
          const due = await store.dueBilling?.(tenant);
          if (!due) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Cobrança interna indisponível.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(due)); return;
        }
        if (pathname === '/api/internal/payments/process' && req.method === 'POST') {
          const result = await store.processPayments?.(tenant);
          if (!result) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Processamento de pagamentos indisponível.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(result)); return;
        }
        if (pathname === '/api/internal/commercial' && req.method === 'POST') {
          const result = await store.commercialOperation?.(tenant, data);
          if (!result) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Operações comerciais internas indisponíveis.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(result)); return;
        }
        if (pathname === '/api/internal/notifications/due' && req.method === 'GET') {
          const due = await store.dueNotifications?.(tenant, Number(new URL(req.url, 'http://localhost').searchParams.get('limit') ?? 100));
          if (!due) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Fila de notificações indisponível.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(due)); return;
        }
        if (req.method === 'GET' && (pathname === '/api/internal/domains/pending' || pathname === '/api/internal/alerts')) {
          const rows = await (pathname === '/api/internal/alerts' ? store.alerts?.(tenant) : store.pendingDomains?.(tenant));
          if (!rows) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Indisponível neste armazenamento.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(rows)); return;
        }
        if (pathname === '/api/internal/domains/status' && req.method === 'POST') {
          const saved = await store.updateDomainStatus?.(tenant, data);
          if (!saved) { res.writeHead(404, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Domínio não encontrado.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/notifications' && req.method === 'POST') {
          const saved = await store.queueNotification?.(tenant, data);
          if (!saved) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Fila de notificações indisponível.'})); return; }
          res.writeHead(saved.duplicate ? 200 : 201, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/notifications/ack' && req.method === 'POST') {
          const saved = await store.ackNotification?.(tenant, data);
          if (!saved) { res.writeHead(404, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Notificação não encontrada.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/notification-preferences' && req.method === 'POST') {
          const saved = await store.setNotificationPreference?.(tenant, data);
          if (!saved) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Preferências indisponíveis.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/newsletter/campaigns' && req.method === 'POST') {
          const saved = await store.createNewsletterCampaign?.(tenant, data);
          if (!saved) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Campanhas indisponíveis.'})); return; }
          res.writeHead(201, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/newsletter/filter' && req.method === 'POST') {
          const recipients = await store.filterNewsletterRecipients?.(tenant, data.recipients);
          if (!recipients) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Filtro de newsletter indisponível.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({recipients})); return;
        }
        if (pathname === '/api/internal/newsletter/due' && req.method === 'GET') {
          const campaigns = await store.dueNewsletterCampaigns?.(tenant, Number(new URL(req.url, 'http://localhost').searchParams.get('limit') ?? 20));
          if (!campaigns) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Fila de campanhas indisponível.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(campaigns)); return;
        }
        if (pathname === '/api/internal/newsletter/ack' && req.method === 'POST') {
          const saved = await store.ackNewsletterCampaign?.(tenant, data);
          if (!saved) { res.writeHead(404, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Campanha não encontrada.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/newsletter/suppressions' && req.method === 'POST') {
          const saved = await store.setNewsletterSuppression?.(tenant, data);
          if (!saved) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Supressões indisponíveis.'})); return; }
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        if (pathname === '/api/internal/products' && req.method === 'POST') {
          const saved = await store.createProduct?.(tenant, data);
          if (!saved) { res.writeHead(501, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Produtos indisponíveis.'})); return; }
          res.writeHead(201, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return;
        }
        res.writeHead(404).end();
      } catch (error) { res.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error: error?.message ?? 'Solicitação interna inválida.'})); }
      return;
    }
    const resolveMemberRole = (academyTenant, subject) => store.memberRole?.(academyTenant, subject);
    const persistMember = (academyTenant, subject, role) => store.setMember?.(academyTenant, subject, role, true);
    if (req.url?.startsWith('/auth/')) { await authenticate(req,res,tenant,resolveMemberRole,persistMember); return; }
    if (req.url?.startsWith('/api/webhooks/payments') && process.env.PAYMENTS_WEBHOOK_SECRET) {
      await store.handle(req,res,tenant,'webhook','webhook'); return;
    }
    if (req.url?.startsWith('/api/webhooks/mercadopago')) {
      await store.handle(req,res,tenant,'webhook','webhook'); return;
    }
    if (req.url === '/api/me') {
      const authorized = await authenticate(req, res, tenant, resolveMemberRole, persistMember);
      if (!authorized) { res.writeHead(401).end(); return; }
      res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({ tenant, subject: authorized.sub, role: authorized.role }));
      return;
    }
    if ((req.url?.startsWith('/api/recordings') || req.url?.startsWith('/api/courses') || req.url?.startsWith('/api/enrollments') || req.url?.startsWith('/api/tracks') || req.url?.startsWith('/api/attachments/') || req.url?.startsWith('/api/cohorts') || req.url?.startsWith('/api/sessions') || req.url?.startsWith('/api/admin/') || req.url?.startsWith('/api/webhooks/payments') || req.url?.startsWith('/api/student/'))) {
      const authorized = await authenticate(req,res,tenant,resolveMemberRole,persistMember);
      if (!authorized) { res.writeHead(401).end(); return; }
      if(!req.url.startsWith('/api/student/') && !['producer','admin'].includes(authorized.role)) {res.writeHead(403).end();return;}
      if (req.method !== 'GET' && req.headers.origin !== 'http://'+req.headers.host && req.headers.origin !== 'https://'+req.headers.host) { res.writeHead(403).end(); return; }
      if (req.url === '/api/admin/template' && req.method === 'PATCH') {
        try {
          const body = await requestJson(req);
          if (!templates.has(body.template)) { res.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Template inválido.'})); return; }
          const saved = await store.setTemplate(tenant, body.template);
          brand.template = saved?.template ?? body.template;
          res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({template: body.template}));
        } catch { res.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error:'JSON inválido.'})); }
        return;
      }
      if (pathname === '/api/admin/members' && ['GET','POST'].includes(req.method) || pathname.startsWith('/api/admin/members/') && req.method === 'DELETE') {
        if (authorized.role !== 'admin') { res.writeHead(403).end(); return; }
        try {
          if (req.method === 'GET') { res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(await store.members(tenant))); return; }
          if (req.method === 'POST') { const body=await requestJson(req); const saved=await store.setMember(tenant,body.subject,body.role,body.active!==false); res.writeHead(201, {'Content-Type':'application/json'}).end(JSON.stringify(saved)); return; }
          const subject=decodeURIComponent(pathname.slice('/api/admin/members/'.length)); await store.removeMember(tenant,subject); res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({deleted:true}));
        } catch { res.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Membro inválido.'})); }
        return;
      }
      if (pathname === '/api/admin/readiness' && req.method === 'GET') {
        const checks = {
          https: String(process.env.PUBLIC_ORIGIN ?? '').startsWith('https://'),
          oidc: Boolean(process.env.PUBLIC_ORIGIN && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET),
          r2: Boolean(process.env.R2_ENDPOINT && process.env.R2_BUCKET && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY),
          emailProvider: Boolean(process.env.EMAIL_PROVIDER_URL && process.env.EMAIL_PROVIDER_TOKEN),
          paymentWebhook: Boolean(process.env.PAYMENTS_WEBHOOK_SECRET),
          mercadopagoWebhook: Boolean(process.env.MERCADOPAGO_WEBHOOK_SECRET),
          n8nEmail: Boolean(process.env.N8N_EMAIL_WEBHOOK_URL && process.env.N8N_EMAIL_WEBHOOK_TOKEN),
          mediaWorker: process.env.MEDIA_ASYNC_PROCESSING === 'true',
          mediaTranscode: ffmpegAvailable,
          n8nPayments: Boolean(process.env.N8N_PAYMENT_WEBHOOK_URL && process.env.N8N_WEBHOOK_TOKEN),
          n8nLiveRoom: Boolean(process.env.N8N_LIVE_ROOM_WEBHOOK_URL && process.env.N8N_WEBHOOK_TOKEN)
        };
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ready: Object.values(checks).every(Boolean), checks }));
        return;
      }
      if (pathname === '/api/admin/students/search' && req.method === 'GET') {
        try {
          const query = new URL(req.url ?? '/', 'http://localhost').searchParams.get('q') ?? '';
          const results = await searchOidcDirectory(query);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(results));
        } catch (error) {
          const status = Number.isInteger(error?.statusCode) ? error.statusCode : 502;
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: error?.message ?? 'Diretório indisponível.' }));
        }
        return;
      }
      if (pathname === '/api/admin/brand-assets' && req.method === 'POST') {
        try {
          const body = await requestJson(req);
          const type = body.type === 'favicon' ? 'favicon' : body.type === 'logo' ? 'logo' : '';
          const match = typeof body.dataUrl === 'string' && body.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|x-icon));base64,([A-Za-z0-9+/=]+)$/i);
          if (!type || !match) throw Error('Arquivo inválido.');
          const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
          const data = Buffer.from(match[2], 'base64');
          if (!data.length || data.length > 2 * 1024 * 1024) throw Error('Arquivo acima do limite.');
          const validSignature = mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
            : mime === 'image/jpeg' ? data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
            : mime === 'image/webp' ? data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP'
            : data.subarray(0, 4).equals(Buffer.from('00000100', 'hex'));
          if (!validSignature) throw Error('Assinatura do arquivo inválida.');
          const digest = (await import('node:crypto')).createHash('sha256').update(data).digest('hex');
          const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/x-icon' ? 'ico' : 'jpg';
          const key = `${tenant}/brand/${type}-${digest}`;
          await objects.put(key, data, digest);
          const url = `/api/brand-assets/${type}/${digest}.${extension}`;
          const current = await store.brand(tenant);
          const saved = await store.setBrand(tenant, { ...current, logoUrl: type === 'logo' ? url : current.logo_url, faviconUrl: type === 'favicon' ? url : current.favicon_url, theme: current.theme });
          res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url, brand: saved }));
        } catch (error) { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message === 'Arquivo acima do limite.' ? error.message : 'Arquivo inválido.' })); }
        return;
      }
      // Desligado por padrão: o Auth hoje envia email_verified sempre verdadeiro.
      if (pathname === '/api/student/courses' && authorized.email && process.env.ACADEMY_CLAIM_BY_EMAIL === '1') await store.claimPurchases?.(tenant, authorized.sub, authorized.email);
      await store.handle(req,res,tenant,authorized.sub,authorized.role); return;
    }
    if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }).end(); return; }
    if (req.url === '/api/academy') {
      const persistedBrand = await store.brand?.(tenant);
      if (persistedBrand) brand = { ...brand, ...persistedBrand };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(brand));
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) { res.writeHead(404).end(); return; }
    const allowedRoles = protectedPages.get(pathname);
    if (allowedRoles) {
      const authorized = await authenticate(req, res, tenant, resolveMemberRole, persistMember);
      if (!authorized) {
        const returnTo = encodeURIComponent(pathname);
        res.writeHead(302, { Location: '/auth/login?return_to=' + returnTo }).end();
        return;
      }
      if (!allowedRoles.has(authorized.role)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Você não tem permissão para acessar esta área.'); return; }
    }
    try {
      const body = await readFile(new URL('./public/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' }).end(body);
    } catch { res.writeHead(500).end(); }
  });
  server.on('close', () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  academyServer().listen(port, '127.0.0.1', () => console.log('Estúdio em http://localhost:' + port));
}
