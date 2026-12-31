import { randomUUID } from 'node:crypto';

const clean = (value, max = 255) => String(value ?? '').trim().slice(0, max);

export function notificationsCatalog(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, event TEXT NOT NULL,
      recipient TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'email',
      subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      UNIQUE(tenant, idempotency_key)
    );
    CREATE TABLE IF NOT EXISTS notification_preferences (
      tenant TEXT NOT NULL, subject TEXT NOT NULL,
      email_enabled INTEGER NOT NULL DEFAULT 1, in_app_enabled INTEGER NOT NULL DEFAULT 1,
      updated INTEGER NOT NULL, PRIMARY KEY(tenant, subject)
    );
    CREATE TABLE IF NOT EXISTS newsletter_campaigns (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, title TEXT NOT NULL,
      subject TEXT NOT NULL, body TEXT NOT NULL, segment TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL DEFAULT 'draft', scheduled_for TEXT, recipients TEXT NOT NULL DEFAULT '[]',
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS newsletter_suppressions (
      tenant TEXT NOT NULL, recipient TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'unsubscribe',
      created INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(tenant, recipient)
    );
  `);
  try { db.exec("ALTER TABLE newsletter_campaigns ADD COLUMN recipients TEXT NOT NULL DEFAULT '[]'"); } catch {}
  const send = (res, status, data = {}) => res.writeHead(status, {'Content-Type':'application/json'}).end(JSON.stringify(data));
  const now = () => Date.now();
  const normalizeNotification = (tenant, data) => {
    const event = clean(data.event, 120), recipient = clean(data.recipient, 254), channel = clean(data.channel || 'email', 30);
    const key = clean(data.idempotencyKey || `${event}:${recipient}:${data.reference || ''}`, 255);
    if (!event || !recipient || !key || !['email','in_app','sms','whatsapp'].includes(channel)) throw Error('Notificação inválida.');
    return { tenant, event, recipient, channel, subject: clean(data.subject, 255), body: clean(data.body, 20000), key };
  };
  return {
    queueNotification(tenant, data) {
      const item = normalizeNotification(tenant, data);
      const existing = db.prepare('SELECT * FROM notifications WHERE tenant=? AND idempotency_key=?').get(tenant, item.key);
      if (existing) return { ...existing, duplicate: true };
      const timestamp = now(), id = randomUUID();
      const preference = db.prepare('SELECT email_enabled,in_app_enabled FROM notification_preferences WHERE tenant=? AND subject=?').get(tenant, item.event);
      const disabled = item.channel === 'email' && preference && Number(preference.email_enabled) === 0;
      db.prepare(`INSERT INTO notifications(id,tenant,event,recipient,channel,subject,body,status,idempotency_key,created,updated)
        VALUES(?,?,?,?,?,?,?, ?,?,?,?)`).run(id, tenant, item.event, item.recipient, item.channel, item.subject, item.body, disabled ? 'skipped' : 'queued', item.key, timestamp, timestamp);
      return { ...db.prepare('SELECT * FROM notifications WHERE id=?').get(id), duplicate: false };
    },
    notificationPreferences(tenant) {
      return db.prepare('SELECT * FROM notification_preferences WHERE tenant=? ORDER BY subject').all(tenant);
    },
    setNotificationPreference(tenant, data = {}) {
      const subject = clean(data.subject || data.event, 120);
      if (!subject || !/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(subject)) throw Error('Preferência inválida.');
      const emailEnabled = data.emailEnabled === undefined ? true : Boolean(data.emailEnabled);
      const inAppEnabled = data.inAppEnabled === undefined ? true : Boolean(data.inAppEnabled);
      const timestamp = now();
      db.prepare(`INSERT INTO notification_preferences(tenant,subject,email_enabled,in_app_enabled,updated) VALUES(?,?,?,?,?)
        ON CONFLICT(tenant,subject) DO UPDATE SET email_enabled=excluded.email_enabled,in_app_enabled=excluded.in_app_enabled,updated=excluded.updated`).run(tenant, subject, emailEnabled ? 1 : 0, inAppEnabled ? 1 : 0, timestamp);
      return db.prepare('SELECT * FROM notification_preferences WHERE tenant=? AND subject=?').get(tenant, subject);
    },
    ackNotification(tenant, data) {
      const id = clean(data.id, 80), key = clean(data.idempotencyKey, 255), status = clean(data.status, 30);
      if (!['queued','sent','failed','skipped'].includes(status)) throw Error('Status de notificação inválido.');
      const result = id ? db.prepare('UPDATE notifications SET status=?,attempts=attempts+1,updated=? WHERE tenant=? AND id=?').run(status, now(), tenant, id)
        : db.prepare('UPDATE notifications SET status=?,attempts=attempts+1,updated=? WHERE tenant=? AND idempotency_key=?').run(status, now(), tenant, key);
      if (!result.changes) return null;
      return db.prepare(id ? 'SELECT * FROM notifications WHERE tenant=? AND id=?' : 'SELECT * FROM notifications WHERE tenant=? AND idempotency_key=?').get(tenant, id || key);
    },
    dueNotifications(tenant, limit = 100) {
      const size = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 100;
      return db.prepare(`SELECT * FROM notifications
        WHERE tenant=? AND status='queued' AND channel='email' AND attempts < 5
        ORDER BY created ASC LIMIT ?`).all(tenant, size);
    },
    createCampaign(tenant, data) {
      const title = clean(data.title, 180), subject = clean(data.subject, 255), body = clean(data.body, 50000), segment = clean(data.segment || 'all', 80);
      if (!title || !subject || !body) throw Error('Campanha inválida.');
      const recipients = [...new Set((Array.isArray(data.recipients) ? data.recipients : []).map(value => clean(value, 254).toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))].slice(0, 5000);
      const timestamp = now(), id = randomUUID(), scheduledFor = data.scheduledFor ? clean(data.scheduledFor, 80) : new Date(timestamp).toISOString();
      db.prepare(`INSERT INTO newsletter_campaigns(id,tenant,title,subject,body,segment,status,scheduled_for,recipients,created,updated)
        VALUES(?,?,?,?,?,?, 'scheduled',?,?,?,?)`).run(id, tenant, title, subject, body, segment, scheduledFor, JSON.stringify(recipients), timestamp, timestamp);
      return db.prepare('SELECT * FROM newsletter_campaigns WHERE id=?').get(id);
    },
    dueCampaigns(tenant, limit = 20) {
      const size = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20;
      return db.prepare(`SELECT * FROM newsletter_campaigns WHERE tenant=? AND status='scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY scheduled_for,id LIMIT ?`).all(tenant, new Date().toISOString(), size).map(row => ({...row, recipients: JSON.parse(row.recipients || '[]')}));
    },
    ackCampaign(tenant, data = {}) {
      const id = clean(data.id, 80), status = clean(data.status, 30);
      if (!id || !['sent','failed','cancelled'].includes(status)) throw Error('Status de campanha inválido.');
      const result = db.prepare('UPDATE newsletter_campaigns SET status=?,updated=? WHERE tenant=? AND id=?').run(status, now(), tenant, id);
      return result.changes ? db.prepare('SELECT * FROM newsletter_campaigns WHERE tenant=? AND id=?').get(tenant, id) : null;
    },
    filterRecipients(tenant, recipients = []) {
      const values = [...new Set((Array.isArray(recipients) ? recipients : []).map(value => clean(value, 254).toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))];
      if (!values.length) return [];
      const placeholders = values.map(() => '?').join(',');
      const blocked = new Set(db.prepare(`SELECT recipient FROM newsletter_suppressions WHERE tenant=? AND recipient IN (${placeholders})`).all(tenant, ...values).map(row => row.recipient));
      return values.filter(value => !blocked.has(value));
    },
    setSuppression(tenant, data = {}) {
      const recipient = clean(data.recipient, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw Error('Destinatário inválido.');
      if (data.suppressed === false) db.prepare('DELETE FROM newsletter_suppressions WHERE tenant=? AND recipient=?').run(tenant, recipient);
      else db.prepare(`INSERT INTO newsletter_suppressions(tenant,recipient,reason,created,updated) VALUES(?,?,?,?,?)
        ON CONFLICT(tenant,recipient) DO UPDATE SET reason=excluded.reason,updated=excluded.updated`).run(tenant, recipient, clean(data.reason || 'unsubscribe', 80), now(), now());
      return { recipient, suppressed: data.suppressed !== false };
    },
    async handle(req, res, tenant, role, body) {
      const url = new URL(req.url, 'http://localhost');
      if (!['producer','admin'].includes(role)) { send(res, 403, {error:'Acesso negado.'}); return true; }
      if (url.pathname === '/api/admin/notifications' && req.method === 'GET') {
        send(res, 200, db.prepare('SELECT * FROM notifications WHERE tenant=? ORDER BY created DESC LIMIT 200').all(tenant)); return true;
      }
      if (url.pathname === '/api/admin/notification-preferences' && req.method === 'GET') {
        send(res, 200, this.notificationPreferences(tenant)); return true;
      }
      if (url.pathname === '/api/admin/notification-preferences' && req.method === 'POST') {
        try { const payload = typeof body === 'function' ? JSON.parse((await body(req, 4096)).toString()) : body; send(res, 200, this.setNotificationPreference(tenant, payload)); } catch (error) { send(res, 400, {error: error.message}); } return true;
      }
      if (url.pathname === '/api/admin/newsletter/campaigns' && req.method === 'GET') {
        send(res, 200, db.prepare('SELECT * FROM newsletter_campaigns WHERE tenant=? ORDER BY created DESC').all(tenant)); return true;
      }
      if (url.pathname === '/api/admin/newsletter/suppressions' && req.method === 'GET') {
        send(res, 200, db.prepare('SELECT recipient,reason,created,updated FROM newsletter_suppressions WHERE tenant=? ORDER BY recipient').all(tenant)); return true;
      }
      if (url.pathname === '/api/admin/newsletter/suppressions' && req.method === 'POST') {
        try { const payload = typeof body === 'function' ? JSON.parse((await body(req, 4096)).toString()) : body; send(res, 200, this.setSuppression(tenant, payload)); } catch (error) { send(res, 400, {error: error.message}); } return true;
      }
      return false;
    },
    close() {}
  };
}
