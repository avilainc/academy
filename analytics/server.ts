import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { InvalidPayload, openStore } from './store.ts';
import { analytics, parseFilters, resolveRange } from './queries.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/charts.js', ['charts.js', 'text/javascript']],
  ['/views.js', ['views.js', 'text/javascript']],
  ['/ui.js', ['ui.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/tracker.js', ['tracker.js', 'text/javascript']]
]);

const MAX_BODY = 16 * 1024;

async function body(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > MAX_BODY) throw new InvalidPayload('mensagem acima de 16 KiB');
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new InvalidPayload('JSON inválido'); }
}

export interface Options { directory?: string; dashboardHosts?: string[]; trustProxy?: boolean; now?: () => number }

export function analyticsServer(options: Options = {}) {
  const store = openStore(options.directory ?? process.env.ANALYTICS_DATA_DIRECTORY ?? './data');
  const read = analytics(store.db);
  const now = options.now ?? Date.now;
  // O painel só responde nestes hosts. Isso impede DNS rebinding contra a API
  // local enquanto o login OIDC do painel não estiver integrado.
  const dashboardHosts = new Set(options.dashboardHosts ?? ['localhost', '127.0.0.1', 'analytics.localhost',
    ...(process.env.ANALYTICS_DASHBOARD_HOSTS?.split(',').map(host => host.trim()).filter(Boolean) ?? [])]);
  const trustProxy = options.trustProxy ?? process.env.ANALYTICS_TRUST_PROXY === '1';

  function clientIp(req: IncomingMessage) {
    const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
    return forwarded || req.socket.remoteAddress || '';
  }

  async function collect(req: IncomingMessage, res: ServerResponse, url: URL) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const client = store.client(url.searchParams.get('client') ?? (req.headers['analytics-client-id'] as string | undefined));
    const browserAllowed = !!client && !client.secret_hash && !!origin && client.origins.includes(origin);
    if (browserAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (!browserAllowed) { res.writeHead(403).end(); return; }
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, analytics-client-id', 'Access-Control-Max-Age': '86400' }).end();
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST, OPTIONS' }).end(); return; }
    const secret = req.headers['analytics-client-secret'];
    if (!store.authorize(client, origin, typeof secret === 'string' ? secret : undefined)) { res.writeHead(401).end(); return; }
    const message = await body(req);
    const result = store.ingest(client!, message, { ip: clientIp(req), agent: String(req.headers['user-agent'] ?? ''), now: now() });
    res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  }

  function dashboard(req: IncomingMessage, res: ServerResponse, url: URL) {
    const send = (status: number, data: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }).end(); return; }
    if (url.pathname === '/api/projects') { send(200, read.projects()); return; }
    const match = url.pathname.match(/^\/api\/projects\/([a-z0-9-]{2,40})\/([a-z-]+)(?:\/(.+))?$/);
    if (!match) { send(404, { error: 'rota desconhecida' }); return; }
    const [, projectId, resource, item] = match;
    const project = read.project(projectId);
    if (!project) { send(404, { error: 'projeto desconhecido' }); return; }
    const params = url.searchParams;
    const range = () => resolveRange(params, project.timezone, now());
    const id = item ? decodeURIComponent(item) : null;
    switch (resource) {
      case 'overview': send(200, read.overview(projectId, range(), parseFilters(params))); return;
      case 'breakdown': send(200, read.breakdown(projectId, range(), parseFilters(params), params.get('dimension') ?? '')); return;
      case 'realtime': send(200, read.realtime(projectId, now())); return;
      case 'events': send(200, read.events(projectId, params, params.get('range') === 'all' ? null : range())); return;
      case 'event-stats': send(200, read.eventStats(projectId, params, range())); return;
      case 'event-names': send(200, read.eventNames(projectId)); return;
      case 'property-keys': send(200, read.propertyKeys(projectId, params.get('event'))); return;
      case 'profiles':
        if (id) { const found = read.profile(projectId, id); found ? send(200, found) : send(404, { error: 'perfil não encontrado' }); return; }
        send(200, read.profiles(projectId, params)); return;
      case 'journey': send(200, read.journey(projectId, params)); return;
      case 'sessions':
        if (id) { const found = read.session(projectId, id); found ? send(200, found) : send(404, { error: 'sessão não encontrada' }); return; }
        send(200, read.sessionsList(projectId, params, range())); return;
      case 'funnel': send(200, read.funnel(projectId, params, range())); return;
      case 'clients':
        send(200, store.db.prepare('SELECT id,name,origins,secret_hash IS NOT NULL AS server FROM clients WHERE project_id=? ORDER BY created').all(projectId)
          .map((row: any) => ({ ...row, origins: JSON.parse(row.origins), server: !!row.server })));
        return;
      default: send(404, { error: 'rota desconhecida' });
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api/track') { await collect(req, res, url); return; }
      if (url.pathname === '/tracker.js' && req.method === 'GET') {
        const script = await readFile(new URL('./public/tracker.js', import.meta.url));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Cross-Origin-Resource-Policy': 'cross-origin' }).end(script);
        return;
      }
      const host = req.headers.host?.toLowerCase().replace(/:\d+$/, '') ?? '';
      if (!dashboardHosts.has(host)) { res.writeHead(421).end(); return; }
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (url.pathname.startsWith('/api/')) { dashboard(req, res, url); return; }
      if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }).end(); return; }
      const asset = assets.get(url.pathname);
      if (!asset) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
      const content = await readFile(new URL('./public/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' }).end(content);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof InvalidPayload) { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message })); return; }
      console.error(error);
      res.writeHead(500).end();
    }
  });
  server.on('close', () => store.close());
  return Object.assign(server, { store });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ANALYTICS_PORT ?? 3100);
  analyticsServer().listen(port, '127.0.0.1', () => console.log('Ávila Analytics em http://localhost:' + port));
}
