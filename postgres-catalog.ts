import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { addDomainToRegistry, removeDomainFromRegistry } from './domain-registry.ts';
import { PostgresCourses } from './persistence/courses.ts';
import { PostgresLearning } from './persistence/learning.ts';
import { PostgresRecordings, UploadConflict } from './persistence/recordings.ts';
import { PostgresAttachments } from './persistence/attachments.ts';
import { PostgresCommercial } from './persistence/commercial.ts';
import { PostgresTracks } from './persistence/tracks.ts';
import { PostgresTraining } from './persistence/training.ts';
import { claimGrants } from './persistence/access.ts';
import { collectAlerts, diagnoseDomain } from './operations.ts';
import { searchOidcDirectory } from './directory.ts';
import { sendTransactionalEmail } from './email.ts';
import { createPaymentThroughN8n, provisionDomainThroughN8n } from './n8n.ts';
import { createLiveKitTokenThroughN8n, createLiveRoomThroughN8n } from './n8n.ts';
import { mercadoPagoWebhook } from './payment-webhooks.ts';

async function body(req, limit) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('size');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function json(req, limit) { return JSON.parse((await body(req, limit)).toString()); }
async function signedJson(req, limit) {
  const raw = await body(req, limit);
  const secret = process.env.PAYMENTS_WEBHOOK_SECRET;
  if (!secret && process.env.ACADEMY_STORAGE === 'postgres') {
    const error = new Error('Webhook de pagamentos não configurado com assinatura.');
    error.statusCode = 503;
    throw error;
  }
  if (secret) {
    const supplied = String(req.headers['x-academy-signature'] ?? '').trim().toLowerCase();
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    const a = Buffer.from(supplied, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      const error = new Error('Assinatura inválida.');
      error.statusCode = 401;
      throw error;
    }
  }
  return JSON.parse(raw.toString());
}

export class PostgresCatalog {
  private database;
  private recordings;
  private courses;
  private learning;
  private attachments;
  private commercial;
  private training;

  constructor(database, objects) {
    this.database = database;
    this.recordings = new PostgresRecordings(database, objects);
    this.courses = new PostgresCourses(database);
    this.learning = new PostgresLearning(database);
    this.attachments = new PostgresAttachments(database, objects);
    this.commercial = new PostgresCommercial(database);
    this.tracks = new PostgresTracks(database);
    this.training = new PostgresTraining(database);
  }

  async brand(tenant) {
    return this.database.transaction(tenant, async connection =>
      (await connection.query('SELECT name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,template,theme FROM academies WHERE id=$1', [tenant])).rows[0] ?? null
    );
  }

  async createProduct(tenant, data) {
    return this.commercial.module(tenant, 'products', 'POST', null, data);
  }

  async setBrand(tenant, data) {
    const name=data?.name, color=data?.color, logoUrl=String(data?.logoUrl??''), faviconUrl=String(data?.faviconUrl??''), emailFromName=String(data?.emailFromName??''), emailReplyTo=String(data?.emailReplyTo??''), emailFooter=String(data?.emailFooter??''), theme=data?.theme===undefined?null:String(data.theme);
    const validUrl=value=>!value||((/^https:\/\//i.test(value)||/^\//.test(value))&&value.length<=2048)||(/^data:image\/(png|jpeg|jpg|webp|x-icon);base64,[A-Za-z0-9+/=]+$/.test(value)&&value.length<=2800000);
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || !validUrl(logoUrl) || !validUrl(faviconUrl) || (theme !== null && !['dark','light'].includes(theme)) || emailFromName.length>120 || emailReplyTo.length>254 || emailFooter.length>2000 || (emailReplyTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailReplyTo))) throw new Error('Marca inválida.');
    return this.database.transaction(tenant, async connection =>
      (await connection.query(`UPDATE academies SET name=$1,color=$2,logo_url=$3,favicon_url=$4,email_from_name=$5,email_reply_to=$6,email_footer=$7,theme=COALESCE($8,theme) WHERE id=$9
        RETURNING name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,template,theme`, [name.trim(), color.toLowerCase(), logoUrl, faviconUrl, emailFromName, emailReplyTo, emailFooter, theme, tenant])).rows[0] ?? null
    );
  }

  async setTemplate(tenant, template) {
    if (!['grid','list'].includes(template)) throw new Error('Template inválido.');
    return this.database.transaction(tenant, async connection =>
      (await connection.query('UPDATE academies SET template=$1 WHERE id=$2 RETURNING name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,template,theme', [template, tenant])).rows[0] ?? null
    );
  }

  async memberRole(tenant, subject) {
    return this.database.transaction(tenant, async connection => (await connection.query('SELECT role FROM members WHERE tenant=$1 AND subject=$2 AND active=true', [tenant, subject])).rows[0]?.role ?? null);
  }

  async members(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query('SELECT subject,role,active FROM members WHERE tenant=$1 ORDER BY subject', [tenant])).rows);
  }

  async setMember(tenant, subject, role, active=true) {
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 255 || !['admin','producer','student'].includes(role)) throw new Error('Membro inválido.');
    return this.database.transaction(tenant, async connection => (await connection.query(`INSERT INTO members(tenant,subject,role,active) VALUES($1,$2,$3,$4)
      ON CONFLICT(tenant,subject) DO UPDATE SET role=EXCLUDED.role,active=EXCLUDED.active
      RETURNING subject,role,active`, [tenant, subject.trim(), role, Boolean(active)])).rows[0]);
  }

  async removeMember(tenant, subject) {
    return this.database.transaction(tenant, async connection => { await connection.query('DELETE FROM members WHERE tenant=$1 AND subject=$2', [tenant, subject]); return { deleted: true }; });
  }

  async queueNotification(tenant, data = {}) {
    const event = String(data.event ?? '').trim().slice(0, 120);
    const recipient = String(data.recipient ?? '').trim().slice(0, 254);
    const channel = String(data.channel ?? 'email').trim();
    const idempotencyKey = String(data.idempotencyKey ?? `${event}:${recipient}:${data.reference ?? ''}`).trim().slice(0, 255);
    if (!event || !recipient || !idempotencyKey || !['email','in_app','sms','whatsapp'].includes(channel)) throw Error('Notificação inválida.');
    return this.database.transaction(tenant, async connection => {
      const existing = (await connection.query('SELECT * FROM notifications WHERE tenant=$1 AND idempotency_key=$2', [tenant, idempotencyKey])).rows[0];
      if (existing) return { ...existing, duplicate: true };
      const preference = (await connection.query('SELECT email_enabled,in_app_enabled FROM notification_preferences WHERE tenant=$1 AND subject=$2', [tenant, event])).rows[0];
      const status = channel === 'email' && preference && preference.email_enabled === false ? 'skipped' : 'queued';
      return { ...(await connection.query(`INSERT INTO notifications(id,tenant,event,recipient,channel,subject,body,status,idempotency_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [randomUUID(), tenant, event, recipient, channel, String(data.subject ?? '').slice(0,255), String(data.body ?? '').slice(0,20000), status, idempotencyKey])).rows[0], duplicate: false };
    });
  }

  async notificationPreferences(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query('SELECT * FROM notification_preferences WHERE tenant=$1 ORDER BY subject', [tenant])).rows);
  }

  async setNotificationPreference(tenant, data = {}) {
    const subject = String(data.subject ?? data.event ?? '').trim().slice(0,120);
    if (!subject || !/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(subject)) throw Error('Preferência inválida.');
    const emailEnabled = data.emailEnabled === undefined ? true : Boolean(data.emailEnabled);
    const inAppEnabled = data.inAppEnabled === undefined ? true : Boolean(data.inAppEnabled);
    return this.database.transaction(tenant, async connection => (await connection.query(`INSERT INTO notification_preferences(tenant,subject,email_enabled,in_app_enabled)
      VALUES($1,$2,$3,$4) ON CONFLICT(tenant,subject) DO UPDATE SET email_enabled=EXCLUDED.email_enabled,in_app_enabled=EXCLUDED.in_app_enabled,updated_at=now() RETURNING *`, [tenant, subject, emailEnabled, inAppEnabled])).rows[0]);
  }

  async ackNotification(tenant, data = {}) {
    const status = String(data.status ?? '').trim();
    if (!['queued','sent','failed','skipped'].includes(status)) throw Error('Status de notificação inválido.');
    const selector = data.id ? ['id', String(data.id)] : ['idempotency_key', String(data.idempotencyKey ?? '')];
    if (!selector[1]) return null;
    return this.database.transaction(tenant, async connection => {
      const row = (await connection.query(`UPDATE notifications SET status=$1,attempts=attempts+1,updated_at=now()
        WHERE tenant=$2 AND ${selector[0]}=$3 RETURNING *`, [status, tenant, selector[1]])).rows[0];
      return row ?? null;
    });
  }

  async dueNotifications(tenant, limit = 100) {
    const size = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 100;
    return this.database.transaction(tenant, async connection => (await connection.query(`SELECT * FROM notifications
      WHERE tenant=$1 AND status='queued' AND channel='email' AND attempts < 5
      ORDER BY created_at ASC LIMIT $2`, [tenant, size])).rows);
  }

  async updateDomainStatus(tenant, data = {}) {
    const hostname = String(data.hostname ?? '').trim().toLowerCase();
    const provider = String(data.provider ?? '').trim().slice(0, 40);
    const providerId = String(data.providerId ?? '').trim().slice(0, 160);
    const providerStatus = String(data.status ?? '').trim().slice(0, 60);
    if (!hostname || !provider || !providerStatus || !/^[a-z0-9][a-z0-9.-]{0,251}$/.test(hostname)) throw Error('Status de domínio inválido.');
    return this.database.transaction(tenant, async connection => (await connection.query(`UPDATE domains SET provider=$1,provider_id=$2,provider_status=$3,provider_response=$4::jsonb,provider_updated=now()
      WHERE tenant=$5 AND hostname=$6 RETURNING hostname,verified_at,provider,provider_id,provider_status,provider_response,provider_updated`,
      [provider, providerId, providerStatus, JSON.stringify(data.providerResponse ?? {}), tenant, hostname])).rows[0] ?? null);
  }

  async alerts(tenant) {
    return this.database.transaction(tenant, connection => collectAlerts(connection, tenant));
  }

  async pendingDomains(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query(
      "SELECT hostname,provider_id,provider_status FROM domains WHERE tenant=$1 AND provider_status<>'active' AND hostname<>'academy.avilaops.com' ORDER BY hostname LIMIT 100", [tenant])).rows);
  }

  async filterNewsletterRecipients(tenant, recipients = []) {
    const values = [...new Set((Array.isArray(recipients) ? recipients : []).map(value => String(value ?? '').trim().toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))].slice(0, 5000);
    if (!values.length) return [];
    return this.database.transaction(tenant, async connection => {
      const blocked = new Set((await connection.query('SELECT recipient FROM newsletter_suppressions WHERE tenant=$1 AND recipient = ANY($2::text[])', [tenant, values])).rows.map(row => row.recipient));
      return values.filter(value => !blocked.has(value));
    });
  }

  async setNewsletterSuppression(tenant, data = {}) {
    const recipient = String(data.recipient ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw Error('Destinatário inválido.');
    return this.database.transaction(tenant, async connection => {
      if (data.suppressed === false) await connection.query('DELETE FROM newsletter_suppressions WHERE tenant=$1 AND recipient=$2', [tenant, recipient]);
      else await connection.query(`INSERT INTO newsletter_suppressions(tenant,recipient,reason) VALUES($1,$2,$3)
        ON CONFLICT(tenant,recipient) DO UPDATE SET reason=EXCLUDED.reason,updated_at=now()`, [tenant, recipient, String(data.reason ?? 'unsubscribe').slice(0,80)]);
      return { recipient, suppressed: data.suppressed !== false };
    });
  }

  async createNewsletterCampaign(tenant, data = {}) {
    const title = String(data.title ?? '').trim().slice(0,180), subject = String(data.subject ?? '').trim().slice(0,255), body = String(data.body ?? '').trim().slice(0,50000);
    if (!title || !subject || !body) throw Error('Campanha inválida.');
    const recipients = [...new Set((Array.isArray(data.recipients) ? data.recipients : []).map(value => String(value ?? '').trim().toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))].slice(0, 5000);
    return this.database.transaction(tenant, async connection => (await connection.query(`INSERT INTO newsletter_campaigns(id,tenant,title,subject,body,segment,status,scheduled_for,recipients)
      VALUES($1,$2,$3,$4,$5,$6,'scheduled',COALESCE($7,now()),$8::jsonb) RETURNING *`, [randomUUID(), tenant, title, subject, body, String(data.segment ?? 'all').slice(0,80), data.scheduledFor || null, JSON.stringify(recipients)])).rows[0]);
  }

  async dueNewsletterCampaigns(tenant, limit = 20) {
    const size = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20;
    return this.database.transaction(tenant, async connection => (await connection.query(`SELECT * FROM newsletter_campaigns WHERE tenant=$1 AND status='scheduled' AND scheduled_for <= now() ORDER BY scheduled_for,id LIMIT $2`, [tenant, size])).rows);
  }

  async ackNewsletterCampaign(tenant, data = {}) {
    const id = String(data.id ?? '').trim(), status = String(data.status ?? '').trim();
    if (!id || !['sent','failed','cancelled'].includes(status)) throw Error('Status de campanha inválido.');
    return this.database.transaction(tenant, async connection => (await connection.query('UPDATE newsletter_campaigns SET status=$1,updated_at=now() WHERE tenant=$2 AND id=$3 RETURNING *', [status, tenant, id])).rows[0] ?? null);
  }

  async dueBilling(tenant) { return this.commercial.dueBilling(tenant); }
  async processPayments(tenant) { return this.commercial.processPayments(tenant); }
  async commercialOperation(tenant, input = {}) {
    const resources = new Set(['products','affiliates','leads','contracts','subscriptions','refunds','commissions']);
    const resource = String(input.resource ?? '').trim();
    const method = String(input.method ?? (input.operation ? 'POST' : 'POST')).toUpperCase();
    const id = input.id ? String(input.id).trim() : '';
    const operation = input.operation ? String(input.operation).trim() : '';
    if (!resources.has(resource) || !['GET','POST','PATCH'].includes(method)) throw Object.assign(new Error('Operação comercial inválida.'), { statusCode: 400 });
    if (operation && (!id || !['subscriptions','refunds','commissions'].includes(resource))) throw Object.assign(new Error('Ação comercial inválida.'), { statusCode: 400 });
    const path = operation ? `/api/admin/${resource}/${id}/${operation}` : `/api/admin/${resource}${id ? `/${id}` : ''}`;
    const payload = method === 'GET' ? '' : JSON.stringify(input.data && typeof input.data === 'object' ? input.data : {});
    const req = { url: path, method, headers: {}, async *[Symbol.asyncIterator]() { if (payload) yield Buffer.from(payload); } };
    let status = 200; let response = '';
    const res = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; return this; }, setHeader() {}, end(value = '') { response += String(value); } };
    await this.commercial.handle(req, res, tenant, 'n8n', 'producer');
    let parsed = null; try { parsed = response ? JSON.parse(response) : null; } catch { parsed = { raw: response }; }
    if (status >= 400) throw Object.assign(new Error(parsed?.error ?? 'Operação comercial recusada.'), { statusCode: status });
    return parsed;
  }

  async claimPurchases(tenant, subject, email) {
    return this.database.transaction(tenant, connection => claimGrants(connection, tenant, subject, email));
  }

  async handle(req, res, tenant, subject, role) {
    if (role === 'admin') role = 'producer';
    const url = new URL(req.url, 'http://localhost');
    const send = (status, data = {}) => {
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      if (url.pathname === '/api/admin/notifications' && req.method === 'GET') { send(200, await this.database.transaction(tenant, async connection => (await connection.query('SELECT * FROM notifications WHERE tenant=$1 ORDER BY created_at DESC LIMIT 200', [tenant])).rows)); return; }
      if (url.pathname === '/api/admin/notification-preferences' && req.method === 'GET') { send(200, await this.notificationPreferences(tenant)); return; }
      if (url.pathname === '/api/admin/notification-preferences' && req.method === 'POST') { send(200, await this.setNotificationPreference(tenant, await json(req, 4096))); return; }
      if (url.pathname === '/api/admin/newsletter/campaigns' && req.method === 'GET') { send(200, await this.database.transaction(tenant, async connection => (await connection.query('SELECT * FROM newsletter_campaigns WHERE tenant=$1 ORDER BY created_at DESC', [tenant])).rows)); return; }
      if (url.pathname === '/api/admin/newsletter/suppressions' && req.method === 'GET') { send(200, await this.database.transaction(tenant, async connection => (await connection.query('SELECT recipient,reason,created_at,updated_at FROM newsletter_suppressions WHERE tenant=$1 ORDER BY recipient', [tenant])).rows)); return; }
      if (url.pathname === '/api/admin/newsletter/suppressions' && req.method === 'POST') { send(200, await this.setNewsletterSuppression(tenant, await json(req, 4096))); return; }
      if (url.pathname === '/api/recordings') {
        if (req.method === 'GET') { send(200, await this.recordings.list(tenant)); return; }
        if (req.method !== 'POST') { send(405); return; }
        send(201, await this.recordings.create(tenant, await json(req, 4096))); return;
      }
      const recording = url.pathname.match(/^\/api\/recordings\/([a-f0-9-]{36})(?:\/(chunks|complete|media))?$/);
      if (recording) {
        const [, id, action] = recording;
        if (!action && req.method === 'GET') { send(200, await this.recordings.find(tenant, id)); return; }
        if (action === 'chunks' && req.method === 'PUT') {
          const number = Number(url.searchParams.get('number'));
          send(200, await this.recordings.putPart(tenant, id, number, await body(req, 8 * 1024 * 1024))); return;
        }
        if (action === 'complete' && req.method === 'POST') {
          send(200, await this.recordings.complete(tenant, id, await json(req, 4096))); return;
        }
        if (action === 'media' && req.method === 'GET') {
          const row = await this.recordings.find(tenant, id);
          if (!row || row.state !== 'ready') { res.writeHead(404).end(); return; }
          await this.media(req, res, tenant, id, row); return;
        }
        send(405); return;
      }
      if (url.pathname === '/api/courses') {
        if (req.method === 'GET') { send(200, await this.courses.outline(tenant)); return; }
        if (req.method === 'POST') { const d = await json(req, 16384); send(201, await this.courses.create(tenant, d.title, d.description)); return; }
        send(405); return;
      }
      if (url.pathname === '/api/tracks') {
        if (req.method === 'GET') { send(200, await this.tracks.list(tenant)); return; }
        if (req.method === 'POST') { const d = await json(req, 16384); send(201, await this.tracks.create(tenant,d.title,d.description,d.published)); return; }
        send(405); return;
      }
      const track = url.pathname.match(/^\/api\/tracks\/([a-f0-9-]{36})\/courses$/);
      if (track) {
        if (req.method === 'GET') { send(200, await this.tracks.courses(tenant,track[1])); return; }
        if (req.method === 'POST') { send(200, await this.tracks.setCourses(tenant,track[1],(await json(req,16384)).courseIds)); return; }
        send(405); return;
      }
      const course = url.pathname.match(/^\/api\/courses\/([a-f0-9-]{36})(?:\/(modules|lessons|reorder))?$/);
      if (course) {
        const [, id, action] = course;
        if (action === 'modules' && req.method === 'POST') { const d = await json(req, 4096); send(201, await this.courses.addModule(tenant, id, d.title)); return; }
        if (action === 'lessons' && req.method === 'POST') { const d = await json(req, 4096); send(201, await this.courses.addLesson(tenant, id, d.recordingId, d.title, d.description)); return; }
        if (action === 'reorder' && req.method === 'POST') { send(200, { saved: await this.courses.reorderModules(tenant, id, (await json(req, 16384)).ids) }); return; }
        send(405); return;
      }
      if (url.pathname === '/api/enrollments') {
        if (req.method === 'GET') { send(200, await this.learning.listEnrollments(tenant)); return; }
        if (req.method === 'POST') { const d = await json(req, 4096); send(200, await this.learning.enroll(tenant, d.courseId, d.subject)); return; }
        send(405); return;
      }
      if (url.pathname === '/api/admin/brand') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') { send(200, await this.brand(tenant)); return; }
        if (req.method === 'PATCH') { const d = await json(req, 8192); send(200, await this.setBrand(tenant, d)); return; }
        send(405); return;
      }
      if (url.pathname === '/api/admin/limits') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') { send(200, await this.commercial.limits(tenant)); return; }
        if (req.method === 'PATCH') { const d = await json(req, 4096); send(200, await this.commercial.setLimits(tenant, d.storageBytes)); return; }
        send(405); return;
      }
      if (url.pathname === '/api/admin/students/search') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        try { send(200, await searchOidcDirectory(url.searchParams.get('q'))); }
        catch (error) { send(error.statusCode ?? 502, { error: error.message }); }
        return;
      }
      if (url.pathname === '/api/admin/email/test') {
        if (role !== 'producer' || req.method !== 'POST') { res.writeHead(403).end(); return; }
        try { send(200, await sendTransactionalEmail(await json(req, 8192))); }
        catch (error) { send(error.statusCode ?? 502, { error: error.message }); }
        return;
      }
      if (url.pathname === '/api/admin/commissions' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.commissions(tenant)); return;
      }
      const commissionAction = url.pathname.match(/^\/api\/admin\/commissions\/([a-f0-9-]{36})\/(approve|pay|cancel)$/);
      if (commissionAction && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        try {
          const updated = await this.commercial.transitionCommission(tenant, commissionAction[1], commissionAction[2], role);
          if (!updated) { send(404, { error: 'Comissão não encontrada.' }); return; }
          send(200, updated);
        } catch (error) { send(error.statusCode ?? 400, { error: error.message }); }
        return;
      }
      if (url.pathname === '/api/admin/commercial-audit' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.audit(tenant)); return;
      }
      if (url.pathname === '/api/admin/commercial-report' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.report(tenant)); return;
      }
      const lifecycle = url.pathname.match(/^\/api\/admin\/(subscriptions|refunds)\/([a-f0-9-]{36})\/(activate|past_due|cancel|approve|reject|process)$/);
      if (lifecycle && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const [, resource, id, operation] = lifecycle;
        const updated = await this.commercial.transition(tenant, resource, id, operation, role);
        if (!updated) { send(404, { error:'Registro não encontrado.' }); return; }
        send(200, updated); return;
      }
      const subscriptionCharge = url.pathname.match(/^\/api\/admin\/subscriptions\/([a-f0-9-]{36})\/charge$/);
      if (subscriptionCharge && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const subscription = await this.database.transaction(tenant, connection => connection.query(
          "SELECT id,title,customer,amount_cents,status FROM subscriptions WHERE tenant=$1 AND id=$2", [tenant, subscriptionCharge[1]]
        ).then(result => result.rows[0]));
        if (!subscription) { send(404,{error:'Assinatura não encontrada.'}); return; }
        if (!['active','past_due'].includes(subscription.status)) { send(409,{error:'A assinatura não está disponível para cobrança.'}); return; }
        try {
          const result = await createPaymentThroughN8n({title: subscription.title, centavos: Number(subscription.amount_cents), reference: `subscription:${subscription.id}`, email: subscription.customer});
          send(200,result);
        } catch (error) { send(error.statusCode??502,{error:error.message}); }
        return;
      }
      const moduleMatch = url.pathname.match(/^\/api\/admin\/(products|affiliates|leads|contracts|subscriptions|refunds)(?:\/([a-f0-9-]{36}))?$/);
      if (moduleMatch) {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const [, resource, id] = moduleMatch;
        const method = req.method === 'PATCH' ? 'PATCH' : req.method;
        send(method === 'GET' && !id ? 200 : method === 'POST' ? 201 : 200, await this.commercial.module(tenant, resource, method, id, method === 'GET' || method === 'DELETE' ? {} : await json(req, 8192))); return;
      }
      if (url.pathname === '/api/admin/billing-settings') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') { send(200, await this.commercial.billingSettings(tenant)); return; }
        if (req.method === 'PATCH') { send(200, await this.commercial.setBillingSettings(tenant, await json(req, 4096))); return; }
        send(405); return;
      }
      if (url.pathname === '/api/admin/domains') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') {
          send(200, await this.database.transaction(tenant, connection => connection.query(
            'SELECT hostname,verified_at,verification_token,created_at,provider,provider_id,provider_status,provider_response,provider_updated FROM domains WHERE tenant=$1 ORDER BY hostname', [tenant]
          ).then(result => result.rows)));
          return;
        }
        if (req.method !== 'POST') { send(405); return; }
        const data = await json(req, 4096);
        const hostname = String(data.hostname ?? '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9.-]{0,251}$/.test(hostname) || hostname.includes('..') || hostname.endsWith('.')) { send(400, { error: 'Domínio inválido.' }); return; }
        const saved = await this.database.transaction(tenant, async connection => (await connection.query(
          `INSERT INTO domains(hostname,tenant,verification_token) VALUES($1,$2,$3)
           ON CONFLICT(hostname) DO NOTHING
           RETURNING hostname,verified_at,verification_token,created_at`, [hostname, tenant, randomUUID()]
        )).rows[0]);
        if (!saved) { send(409, { error: 'Este domínio já está cadastrado.' }); return; }
        let automation = { configured: false, status: 'pending' };
        try { automation = await provisionDomainThroughN8n({ tenant, hostname }); }
        catch (error) { automation = { configured: true, status: 'failed', error: error.message }; }
        send(201, { ...saved, automation }); return;
      }
      if (url.pathname === '/api/admin/alerts' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.alerts(tenant)); return;
      }
      const retryNotification = url.pathname.match(/^\/api\/admin\/notifications\/([a-f0-9-]{36})\/retry$/);
      if (retryNotification && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const retried = await this.database.transaction(tenant, async connection => (await connection.query(
          "UPDATE notifications SET status='queued',attempts=0,updated_at=now() WHERE tenant=$1 AND id=$2 AND (status='failed' OR attempts>=5) RETURNING id,status", [tenant, retryNotification[1]])).rows[0]);
        if (!retried) { send(404, { error: 'Notificação com falha não encontrada.' }); return; }
        send(202, retried); return;
      }
      const diagnostics = url.pathname.match(/^\/api\/admin\/domains\/([^/]+)\/diagnostics$/);
      if (diagnostics && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const row = await this.database.transaction(tenant, async connection => (await connection.query(
          'SELECT hostname,verification_token,verified_at,provider,provider_status,provider_updated FROM domains WHERE tenant=$1 AND hostname=$2', [tenant, decodeURIComponent(diagnostics[1]).toLowerCase()])).rows[0]);
        if (!row) { send(404, { error: 'Domínio não encontrado.' }); return; }
        send(200, await diagnoseDomain(row)); return;
      }
      const verifyDomain = url.pathname.match(/^\/api\/admin\/domains\/([^/]+)\/verify$/);
      if (verifyDomain && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const hostname = decodeURIComponent(verifyDomain[1]).toLowerCase();
        const domain = await this.database.transaction(tenant, connection => connection.query(
          'SELECT verification_token FROM domains WHERE tenant=$1 AND hostname=$2', [tenant, hostname]
        ).then(result => result.rows[0]));
        if (!domain) { send(404, { error: 'Domínio não encontrado.' }); return; }
        let records = [];
        try { records = (await resolveTxt(`_avila-academy.${hostname}`)).flat(); } catch {}
        if (!records.includes(domain.verification_token)) { send(400, { error: 'Registro TXT de verificação não encontrado.' }); return; }
        const verified = await this.database.transaction(tenant, connection => connection.query(
          'UPDATE domains SET verified_at=now() WHERE tenant=$1 AND hostname=$2 RETURNING hostname,verified_at', [tenant, hostname]
        ).then(result => result.rows[0]));
        addDomainToRegistry(hostname);
        send(200, verified); return;
      }
      const domain = url.pathname.match(/^\/api\/admin\/domains\/([^/]+)$/);
      if (domain && req.method === 'DELETE') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const hostname = decodeURIComponent(domain[1]).toLowerCase();
        await this.database.transaction(tenant, connection => connection.query('DELETE FROM domains WHERE tenant=$1 AND hostname=$2', [tenant, hostname]));
        removeDomainFromRegistry(hostname);
        send(200, { deleted: true }); return;
      }
      if (url.pathname === '/api/admin/usage' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.usage(tenant)); return;
      }
      if (url.pathname === '/api/admin/media/jobs' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.recordings.jobs(tenant)); return;
      }
      const retryMedia = url.pathname.match(/^\/api\/admin\/media\/jobs\/([a-f0-9-]{36})\/retry$/);
      if (retryMedia && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const retried = await this.recordings.retry(tenant, retryMedia[1]);
        if (!retried) { send(404, { error: 'Processamento não encontrado.' }); return; }
        send(202, retried); return;
      }
      if (url.pathname === '/api/admin/payouts' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.payouts(tenant)); return;
      }
      const payout = url.pathname.match(/^\/api\/admin\/affiliates\/([a-f0-9-]{36})\/payout$/);
      if (payout && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(201, await this.commercial.payoutAffiliate(tenant, payout[1], (await json(req, 4096)).reference, role)); return;
      }
      const retryPayment = url.pathname.match(/^\/api\/admin\/payments\/([a-f0-9-]{36})\/retry$/);
      if (retryPayment && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        const retried = await this.commercial.retryPayment(tenant, retryPayment[1]);
        if (!retried) { send(404, { error: 'Evento com falha não encontrado.' }); return; }
        send(202, retried); return;
      }
      if (url.pathname === '/api/webhooks/payments' && req.method === 'POST') {
        send(202, await this.commercial.payment(tenant, await signedJson(req, 1024 * 1024))); return;
      }
      if (url.pathname === '/api/webhooks/mercadopago' && req.method === 'POST') {
        send(202, await this.commercial.payment(tenant, await mercadoPagoWebhook(req))); return;
      }
      if (url.pathname === '/api/cohorts') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') { send(200, await this.training.cohorts(tenant)); return; }
        if (req.method === 'POST') { const d = await json(req, 8192); send(201, await this.training.createCohort(tenant, d.courseId, d.name, d.startsAt, d.endsAt)); return; }
        send(405); return;
      }
      const cohort = url.pathname.match(/^\/api\/cohorts\/([a-f0-9-]{36})\/(members|sessions)$/);
      if (cohort && role === 'producer') {
        const [, id, action] = cohort;
        if (req.method === 'GET') { send(200, action === 'members' ? await this.training.cohortMembers(tenant, id) : await this.training.sessions(tenant, id)); return; }
        const d = await json(req, 8192);
        if (action === 'members' && req.method === 'POST') { send(200, await this.training.addMember(tenant, id, d.subject)); return; }
        if (action === 'sessions' && req.method === 'POST') { send(201, await this.training.createSession(tenant, id, d.startsAt, d.endsAt)); return; }
      }
      const activity = url.pathname.match(/^\/api\/(cohorts|student\/cohorts)\/([a-f0-9-]{36})\/activities$/);
      if (activity) {
        const [, scope, cohortId] = activity;
        if (scope === 'cohorts' && role === 'producer' && req.method === 'POST') { const d = await json(req, 16384); send(201, await this.training.createActivity(tenant, cohortId, d.title, d.instructions, d.dueAt)); return; }
        if (scope === 'student/cohorts' && req.method === 'GET') { send(200, await this.training.activities(tenant, cohortId, subject)); return; }
      }
      const submission = url.pathname.match(/^\/api\/student\/activities\/([a-f0-9-]{36})\/submission$/);
      if (submission && req.method === 'POST') { const d = await json(req, 65536); send(200, await this.training.submitActivity(tenant, submission[1], subject, d.answer)); return; }
      if (url.pathname === '/api/student/sessions' && req.method === 'GET') { send(200, await this.training.studentSessions(tenant, subject)); return; }
      const session = url.pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/(attendance|feedback)$/);
      if (session) {
        const [, id, action] = session;
        if (action === 'attendance' && req.method === 'POST') { send(200, await this.training.attendance(tenant, id, subject, true)); return; }
        if (action === 'feedback' && req.method === 'POST') { const d = await json(req, 8192); send(200, await this.training.feedback(tenant, id, subject, d.rating, d.comment)); return; }
      }
      const replay = url.pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/replay$/);
      if (replay && req.method === 'PATCH' && role === 'producer') { const d = await json(req, 4096); let result = null; if (d.status) result = await this.training.setStatus(tenant, replay[1], d.status); if (d.recordingId) result = await this.training.linkReplay(tenant, replay[1], d.recordingId); send(200, result ?? {}); return; }
      const room = url.pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/room$/);
      if (room && req.method === 'POST' && (role === 'producer' || role === 'admin')) {
        const session = await this.training.session(tenant, room[1]);
        if (!session) { send(404, {}); return; }
        const result = await createLiveRoomThroughN8n({title: session.cohort_name, startsAt: session.starts_at, endsAt: session.ends_at, reference: session.id});
        send(200, {sessionId: session.id, livekitUrl: process.env.LIVEKIT_URL ?? '', room: result}); return;
      }
      const roomToken = url.pathname.match(/^\/api\/sessions\/([a-f0-9-]{36})\/room-token$/);
      if (roomToken && req.method === 'POST') {
        if (role !== 'producer' && role !== 'admin' && !(await this.training.canJoin(tenant, roomToken[1], subject))) { send(403, {}); return; }
        const session = await this.training.session(tenant, roomToken[1]);
        if (!session) { send(404, {}); return; }
        const result = await createLiveKitTokenThroughN8n({title: session.cohort_name, startsAt: session.starts_at, endsAt: session.ends_at, sessionId: session.id, tenant, subject, role, reference: session.id});
        send(200, {sessionId: session.id, livekitUrl: process.env.LIVEKIT_URL ?? '', room: result}); return;
      }
      const studentReplay = url.pathname.match(/^\/api\/student\/sessions\/([a-f0-9-]{36})\/replay$/);
      if (studentReplay && req.method === 'GET') {
        const access = await this.training.replay(tenant, studentReplay[1], subject);
        if (!access) { res.writeHead(404).end(); return; }
        const row = await this.recordings.find(tenant, access.recording_id);
        await this.media(req, res, tenant, access.recording_id, row); return;
      }
      if (url.pathname === '/api/admin/payments/history' && req.method === 'GET') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        res.setHeader('Cache-Control','no-store');
        send(200, await this.commercial.history(tenant)); return;
      }
      if (url.pathname === '/api/admin/payments/process' && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await this.commercial.processPayments(tenant)); return;
      }
      if (url.pathname === '/api/admin/payments/create' && req.method === 'POST') {
        if (role !== 'producer') { res.writeHead(403).end(); return; }
        send(200, await createPaymentThroughN8n(await json(req, 8192))); return;
      }
      const enrollment = url.pathname.match(/^\/api\/enrollments\/([a-f0-9-]{36})$/);
      if (enrollment && req.method === 'PATCH') { send(200, await this.learning.setActive(tenant, enrollment[1], (await json(req, 4096)).active)); return; }
      if (url.pathname === '/api/student/courses' && req.method === 'GET') { send(200, await this.learning.outline(tenant, subject)); return; }
      const progress = url.pathname.match(/^\/api\/student\/lessons\/([a-f0-9-]{36})\/progress$/);
      if (progress && req.method === 'POST') { const d = await json(req, 4096); send(200, { saved: await this.learning.saveProgress(tenant, subject, progress[1], d.seconds, d.completed) }); return; }
      const studentMedia = url.pathname.match(/^\/api\/student\/lessons\/([a-f0-9-]{36})\/media$/);
      if (studentMedia && req.method === 'GET') {
        const access = await this.learning.access(tenant, subject, studentMedia[1]);
        if (!access) { res.writeHead(404).end(); return; }
        const row = await this.recordings.find(tenant, access.recording_id);
        await this.media(req, res, tenant, access.recording_id, row); return;
      }
      const producerAttachment = url.pathname.match(/^\/api\/attachments\/([a-f0-9-]{36})(?:\/([a-f0-9-]{36}))?$/);
      if (producerAttachment) { await this.handleAttachment(req, res, tenant, subject, producerAttachment, false); return; }
      const studentAttachment = url.pathname.match(/^\/api\/student\/lessons\/([a-f0-9-]{36})\/attachments\/([a-f0-9-]{36})$/);
      if (studentAttachment) { await this.handleAttachment(req, res, tenant, subject, studentAttachment, true); return; }
      send(404);
    } catch (error) {
      const conflict = error instanceof UploadConflict || /conflito|Upload já|sequência|Manifesto/.test(error.message);
      send(error.statusCode ?? (conflict ? 409 : 400), { error: error.message });
    }
  }

  async handleAttachment(req, res, tenant, subject, match, isStudent) {
    const lessonId = match[1];
    const id = match[2];
    if (isStudent) {
      if (req.method !== 'GET' || !id || !await this.learning.access(tenant, subject, lessonId)) { res.writeHead(404).end(); return; }
      const file = await this.attachments.get(tenant, lessonId, id);
      if (!file) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.bytes, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'X-Content-Type-Options': 'nosniff' }).end(file.data);
      return;
    }
    if (req.method === 'GET') { const rows = id ? await this.attachments.get(tenant, lessonId, id) : await this.attachments.list(tenant, lessonId); res.writeHead(rows ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(rows)); return; }
    if (req.method === 'DELETE' && id) { res.writeHead(await this.attachments.delete(tenant, lessonId, id) ? 200 : 404).end(); return; }
    if (req.method !== 'POST' || id) { res.writeHead(405).end(); return; }
    const name = new URL(req.url, 'http://localhost').searchParams.get('name');
    const uploadId = req.headers['x-upload-id'];
    const result = await this.attachments.put(tenant, lessonId, await body(req, 25 * 1024 * 1024), { id: uploadId, name, mime: req.headers['content-type'] });
    res.writeHead(result?.created ? 201 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  }

  async media(req, res, tenant, id, row) {
    const range = req.headers.range;
    let start = 0, end = row.bytes - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${row.bytes}` }).end(); return; }
      if (!match[1]) start = Math.max(0, row.bytes - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= row.bytes) { res.writeHead(416).end(); return; }
    }
    const headers = { 'Content-Type': row.mime, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${row.bytes}`;
    res.writeHead(range ? 206 : 200, headers);
    for await (const part of this.recordings.readRange(tenant, id, start, end)) res.write(part);
    res.end();
  }

  async close() { await this.database.close(); }
}
