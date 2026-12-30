import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { courseCatalog } from './courses.ts';
import { learningCatalog } from './learning.ts';
import { serveMedia } from './media.ts';
import { attachmentsCatalog } from './attachments.ts';
import { randomUUID } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { trainingCatalog } from './training.ts';
import { commercialCatalog } from './commercial.ts';
import { commercialModules } from './commercial-modules.ts';
import { tracksCatalog } from './tracks.ts';
import { searchOidcDirectory } from './directory.ts';
import { sendTransactionalEmail } from './email.ts';
import { updateDomainRegistry } from './domain-registry.ts';
import { notificationsCatalog } from './notifications.ts';
import { provisionDomainThroughN8n } from './n8n.ts';

export function catalog(directory) {
  mkdirSync(directory,{recursive:true});
  const db = new DatabaseSync(resolve(directory,'academy.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS academy_settings (
      tenant TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL CHECK(color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
      logo_url TEXT NOT NULL DEFAULT '', favicon_url TEXT NOT NULL DEFAULT '', email_from_name TEXT NOT NULL DEFAULT '', email_reply_to TEXT NOT NULL DEFAULT '', email_footer TEXT NOT NULL DEFAULT '', template TEXT NOT NULL DEFAULT 'grid', theme TEXT NOT NULL DEFAULT 'dark'
    );
    CREATE TABLE IF NOT EXISTS academy_domains (
      hostname TEXT PRIMARY KEY, tenant TEXT NOT NULL, verification_token TEXT NOT NULL,
      verified_at INTEGER, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS academy_members (
      tenant TEXT NOT NULL, subject TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','producer','student')),
      active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, PRIMARY KEY(tenant,subject)
    );
    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, title TEXT NOT NULL, course TEXT NOT NULL,
      unit TEXT NOT NULL, mime TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'uploading',
      next_chunk INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
      duration_seconds REAL
    );
    CREATE TABLE IF NOT EXISTS media_jobs (
      recording TEXT PRIMARY KEY REFERENCES recordings(id), tenant TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chunks (
      recording TEXT NOT NULL REFERENCES recordings(id), number INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(recording,number)
    );`);
  for (const column of ['logo_url TEXT NOT NULL DEFAULT \'\'', 'favicon_url TEXT NOT NULL DEFAULT \'\'', 'email_from_name TEXT NOT NULL DEFAULT \'\'', 'email_reply_to TEXT NOT NULL DEFAULT \'\'', 'email_footer TEXT NOT NULL DEFAULT \'\'', 'template TEXT NOT NULL DEFAULT \'grid\'', 'theme TEXT NOT NULL DEFAULT \'dark\'']) {
    try { db.exec(`ALTER TABLE academy_settings ADD COLUMN ${column}`); } catch {}
  }
  try { db.exec('ALTER TABLE recordings ADD COLUMN duration_seconds REAL'); } catch {}
  for (const column of ['provider TEXT NOT NULL DEFAULT \'\'', 'provider_id TEXT NOT NULL DEFAULT \'\'', 'provider_status TEXT NOT NULL DEFAULT \'\'', 'provider_response TEXT NOT NULL DEFAULT \'\'', 'provider_updated INTEGER']) {
    try { db.exec(`ALTER TABLE academy_domains ADD COLUMN ${column}`); } catch {}
  }
  const handleCourses = courseCatalog(db);
  const attachments = attachmentsCatalog(db);
  const handleLearning = learningCatalog(db,(req,res,item)=>serveMedia(db,req,res,item),attachments);
  const handleTraining = trainingCatalog(db, (req,res,item)=>serveMedia(db,req,res,item));
  const handleCommercial = commercialCatalog(db);
  const handleCommercialModules = commercialModules(db);
  const notifications = notificationsCatalog(db);
  const handleTracks = tracksCatalog(db);
  function find(tenant,id) { return db.prepare('SELECT * FROM recordings WHERE tenant=? AND id=?').get(tenant,id); }
  async function body(req,limit) {
    const parts=[]; let length=0;
    for await (const part of req) {
      length+=part.length;
      if (length>limit) throw Error('size');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  return {
    close:()=>db.close(),
    brand(tenant) {
      const defaults = tenant === 'demo' ? { name: 'Academia de demonstração', color: '#524a92' } : { name: 'Academia do Abraão', color: '#195f52' };
      db.prepare('INSERT OR IGNORE INTO academy_settings(tenant,name,color) VALUES(?,?,?)').run(tenant, defaults.name, defaults.color);
      return db.prepare('SELECT name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,template,theme FROM academy_settings WHERE tenant=?').get(tenant);
    },
    setBrand(tenant, data) {
      const name=data?.name, color=data?.color, logoUrl=String(data?.logoUrl??''), faviconUrl=String(data?.faviconUrl??''), emailFromName=String(data?.emailFromName??''), emailReplyTo=String(data?.emailReplyTo??''), emailFooter=String(data?.emailFooter??''), existing=this.brand(tenant), theme=data?.theme===undefined?String(existing?.theme??'dark'):String(data.theme);
      const validUrl=value=>!value||((/^https:\/\//i.test(value)||/^\//.test(value))&&value.length<=2048)||(/^data:image\/(png|jpeg|jpg|webp|x-icon);base64,[A-Za-z0-9+/=]+$/.test(value)&&value.length<=2800000);
      if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || !validUrl(logoUrl) || !validUrl(faviconUrl) || !['dark','light'].includes(theme) || emailFromName.length>120 || emailReplyTo.length>254 || emailFooter.length>2000 || (emailReplyTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailReplyTo))) throw new Error('Marca inválida.');
      db.prepare(`INSERT INTO academy_settings(tenant,name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,theme) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(tenant) DO UPDATE SET name=excluded.name,color=excluded.color,logo_url=excluded.logo_url,favicon_url=excluded.favicon_url,email_from_name=excluded.email_from_name,email_reply_to=excluded.email_reply_to,email_footer=excluded.email_footer,theme=excluded.theme`).run(tenant, name.trim(), color.toLowerCase(), logoUrl, faviconUrl, emailFromName, emailReplyTo, emailFooter, theme);
      return db.prepare('SELECT name,color,logo_url,favicon_url,email_from_name,email_reply_to,email_footer,template,theme FROM academy_settings WHERE tenant=?').get(tenant);
    },
    setTemplate(tenant, template) {
      if (!['grid','list'].includes(template)) throw new Error('Template inválido.');
      this.brand(tenant);
      db.prepare('UPDATE academy_settings SET template=? WHERE tenant=?').run(template, tenant);
      return this.brand(tenant);
    },
    memberRole(tenant, subject) {
      return db.prepare("SELECT role FROM academy_members WHERE tenant=? AND subject=? AND active=1").get(tenant, subject)?.role ?? null;
    },
    members(tenant) {
      return db.prepare('SELECT subject,role,active,created FROM academy_members WHERE tenant=? ORDER BY created,subject').all(tenant);
    },
    setMember(tenant, subject, role, active=true) {
      if (typeof subject !== 'string' || !subject.trim() || subject.length > 255 || !['admin','producer','student'].includes(role)) throw new Error('Membro inválido.');
      db.prepare(`INSERT INTO academy_members(tenant,subject,role,active,created) VALUES(?,?,?,?,?)
        ON CONFLICT(tenant,subject) DO UPDATE SET role=excluded.role,active=excluded.active`).run(tenant, subject.trim(), role, active ? 1 : 0, Date.now());
      return db.prepare('SELECT subject,role,active,created FROM academy_members WHERE tenant=? AND subject=?').get(tenant, subject.trim());
    },
    removeMember(tenant, subject) {
      db.prepare('DELETE FROM academy_members WHERE tenant=? AND subject=?').run(tenant, subject);
      return { deleted: true };
    },
    queueNotification(tenant, data) { return notifications.queueNotification(tenant, data); },
    ackNotification(tenant, data) { return notifications.ackNotification(tenant, data); },
    dueNotifications(tenant, limit) { return notifications.dueNotifications(tenant, limit); },
    notificationPreferences(tenant) { return notifications.notificationPreferences(tenant); },
    setNotificationPreference(tenant, data) { return notifications.setNotificationPreference(tenant, data); },
    updateDomainStatus(tenant, data = {}) {
      const hostname = String(data.hostname ?? '').trim().toLowerCase();
      const provider = String(data.provider ?? '').trim().slice(0, 40);
      const providerId = String(data.providerId ?? '').trim().slice(0, 160);
      const providerStatus = String(data.status ?? '').trim().slice(0, 60);
      if (!hostname || !provider || !providerStatus || !/^[a-z0-9][a-z0-9.-]{0,251}$/.test(hostname)) throw Error('Status de domínio inválido.');
      db.prepare(`UPDATE academy_domains SET provider=?,provider_id=?,provider_status=?,provider_response=?,provider_updated=? WHERE tenant=? AND hostname=?`)
        .run(provider, providerId, providerStatus, JSON.stringify(data.providerResponse ?? {}), Date.now(), tenant, hostname);
      return db.prepare('SELECT hostname,verified_at,provider,provider_id,provider_status,provider_response,provider_updated FROM academy_domains WHERE tenant=? AND hostname=?').get(tenant, hostname) ?? null;
    },
    filterNewsletterRecipients(tenant, recipients) { return notifications.filterRecipients(tenant, recipients); },
    setNewsletterSuppression(tenant, data) { return notifications.setSuppression(tenant, data); },
    dueNewsletterCampaigns(tenant, limit) { return notifications.dueCampaigns(tenant, limit); },
    ackNewsletterCampaign(tenant, data) { return notifications.ackCampaign(tenant, data); },
    createNewsletterCampaign(tenant, data) { return notifications.createCampaign(tenant, data); },
    createProduct(tenant, data) { return handleCommercialModules.createProduct?.(tenant, data); },
    dueBilling(tenant) { return handleCommercial.dueBilling?.(tenant) ?? []; },
    processPayments(tenant) { return handleCommercial.processPayments?.(tenant) ?? { processed: 0, ignored: 0 }; },
    commercialOperation(tenant, data) { return handleCommercialModules.commercialOperation?.(tenant, data); },
    resolveDomain(hostname) {
      const row = db.prepare(`SELECT d.tenant,s.name,s.color FROM academy_domains d
        JOIN academy_settings s ON s.tenant=d.tenant WHERE d.hostname=? AND d.verified_at IS NOT NULL`).get(String(hostname).trim().toLowerCase());
      return row ?? null;
    },
    async handle(req,res,tenant,subject,role='producer') {
      const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));};
      if(role==='admin') role='producer';
      if(req.url.startsWith('/api/cohorts') || req.url.startsWith('/api/sessions') || req.url.startsWith('/api/student/sessions')) {await handleTraining(req,res,tenant,subject,role);return;}
      if(req.url.startsWith('/api/student/cohorts/') || req.url.startsWith('/api/student/activities/')) {await handleTraining(req,res,tenant,subject,role);return;}
      if(req.url.startsWith('/api/student/') || req.url.startsWith('/api/enrollments')) {await handleLearning(req,res,tenant,subject);return;}
      if(req.url.startsWith('/api/admin/brand')) {
        try {
          if(role!=='producer') {send(403);return;}
          if(req.method==='GET') {send(200,this.brand(tenant));return;}
          if(req.method==='PATCH') {const data=JSON.parse((await body(req,8192)).toString());send(200,this.setBrand(tenant,data));return;}
          send(405);return;
        } catch { send(400,{error:'Marca inválida.'}); return; }
      }
      if(req.url.startsWith('/api/admin/domains')) {
        try {
          if(role!=='producer') {send(403);return;}
          const url=new URL(req.url,'http://localhost');
          if(url.pathname==='/api/admin/domains'&&req.method==='GET') {send(200,db.prepare('SELECT hostname,verified_at,verification_token,created,provider,provider_id,provider_status,provider_response,provider_updated FROM academy_domains WHERE tenant=? ORDER BY hostname').all(tenant));return;}
          if(url.pathname==='/api/admin/domains'&&req.method==='POST') {
            const data=JSON.parse((await body(req,4096)).toString());
            const hostname=String(data.hostname??'').trim().toLowerCase();
            if(!/^[a-z0-9][a-z0-9.-]{0,251}$/.test(hostname)||hostname.includes('..')||hostname.endsWith('.')) {send(400,{error:'Domínio inválido.'});return;}
            const result=db.prepare('INSERT OR IGNORE INTO academy_domains(hostname,tenant,verification_token,created) VALUES(?,?,?,?)').run(hostname,tenant,randomUUID(),Date.now());
            if(!result.changes){send(409,{error:'Este domínio já está cadastrado.'});return;}
            const saved=db.prepare('SELECT hostname,verified_at,verification_token,created FROM academy_domains WHERE hostname=?').get(hostname);
            let automation={configured:false,status:'pending'}; try { automation=await provisionDomainThroughN8n({tenant,hostname}); } catch(error) { automation={configured:true,status:'failed',error:error.message}; }
            send(201,{...saved,automation});return;
          }
          const verify=url.pathname.match(/^\/api\/admin\/domains\/([^/]+)\/verify$/);
          if(verify&&req.method==='POST') {
            const hostname=decodeURIComponent(verify[1]).toLowerCase();
            const domain=db.prepare('SELECT verification_token FROM academy_domains WHERE tenant=? AND hostname=?').get(tenant,hostname);
            if(!domain){send(404,{error:'Domínio não encontrado.'});return;}
            let records=[];try{records=(await resolveTxt(`_avila-academy.${hostname}`)).flat();}catch{}
            if(!records.includes(domain.verification_token)){send(400,{error:'Registro TXT de verificação não encontrado.'});return;}
            db.prepare('UPDATE academy_domains SET verified_at=? WHERE tenant=? AND hostname=?').run(Date.now(),tenant,hostname);
            updateDomainRegistry(db.prepare('SELECT hostname FROM academy_domains WHERE verified_at IS NOT NULL').all().map(row => row.hostname));
            send(200,db.prepare('SELECT hostname,verified_at FROM academy_domains WHERE tenant=? AND hostname=?').get(tenant,hostname));return;
          }
          const domain=url.pathname.match(/^\/api\/admin\/domains\/([^/]+)$/);
          if(domain&&req.method==='DELETE'){db.prepare('DELETE FROM academy_domains WHERE tenant=? AND hostname=?').run(tenant,decodeURIComponent(domain[1]).toLowerCase());updateDomainRegistry(db.prepare('SELECT hostname FROM academy_domains WHERE verified_at IS NOT NULL').all().map(row => row.hostname));send(200,{deleted:true});return;}
          send(405);return;
        } catch {send(400,{error:'Domínio inválido.'});return;}
      }
      if(req.url.match(/^\/api\/admin\/(products|affiliates|leads|contracts|subscriptions|refunds|commissions|commercial-audit)/)) {if(await handleCommercialModules(req,res,tenant,role)) return;}
      if(req.url.startsWith('/api/admin/notifications') || req.url.startsWith('/api/admin/notification-preferences') || req.url.startsWith('/api/admin/newsletter/campaigns') || req.url.startsWith('/api/admin/newsletter/suppressions')) {
        if(await notifications.handle(req,res,tenant,role,body)) return;
      }
      if(req.url.startsWith('/api/tracks')) {if(await handleTracks(req,res,tenant,role)) return;}
      if(req.url.startsWith('/api/admin/students/search')) {
        if(role!=='producer'){send(403);return;}
        try { const result=await searchOidcDirectory(new URL(req.url,'http://localhost').searchParams.get('q')); send(200,result); }
        catch(error) { send(error.statusCode??502,{error:error.message}); }
        return;
      }
      if(req.url.startsWith('/api/admin/email/test')) {
        if(role!=='producer'||req.method!=='POST'){send(403);return;}
        try { const data=JSON.parse((await body(req,8192)).toString()); send(200,await sendTransactionalEmail(data)); }
        catch(error) { send(error.statusCode??502,{error:error.message}); }
        return;
      }
      const url=new URL(req.url,'http://localhost');
      if (url.pathname === '/api/admin/media/jobs' && req.method === 'GET') {
        if (!['producer','admin'].includes(role)) { send(403, {}); return; }
        send(200, db.prepare(`SELECT j.recording AS recording,j.status,j.attempts,j.error,j.created,j.updated,r.title,r.state,r.bytes
          FROM media_jobs j JOIN recordings r ON r.tenant=j.tenant AND r.id=j.recording
          WHERE j.tenant=? ORDER BY j.updated DESC,j.recording LIMIT 100`).all(tenant)); return;
      }
      const retryMedia = url.pathname.match(/^\/api\/admin\/media\/jobs\/([a-f0-9-]{36})\/retry$/);
      if (retryMedia && req.method === 'POST') {
        if (!['producer','admin'].includes(role)) { send(403, {}); return; }
        const job = db.prepare('SELECT recording FROM media_jobs WHERE tenant=? AND recording=?').get(tenant, retryMedia[1]);
        if (!job) { send(404, { error: 'Processamento não encontrado.' }); return; }
        const now = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare("UPDATE recordings SET state='processing' WHERE tenant=? AND id=?").run(tenant, retryMedia[1]);
          db.prepare("UPDATE media_jobs SET status='queued',attempts=0,error='',updated=? WHERE tenant=? AND recording=?").run(now, tenant, retryMedia[1]);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        send(202, { recording: retryMedia[1], state: 'processing', status: 'queued' }); return;
      }
      if(req.url.startsWith('/api/admin/') || req.url.startsWith('/api/webhooks/payments')) {await handleCommercial(req,res,tenant,role);return;}
      if(req.url.startsWith('/api/attachments/')) {await attachments.handle(req,res,tenant);return;}
      if (req.url.startsWith('/api/courses')) { await handleCourses(req,res,tenant); return; }
      try {
        if (url.pathname==='/api/recordings') {
          if(req.method==='GET') {
            send(200,db.prepare('SELECT id,title,course,unit,mime,state,bytes,created,next_chunk FROM recordings WHERE tenant=? ORDER BY created DESC').all(tenant)); return;
          }
          if(req.method!=='POST') {send(405,{});return;}
          const data=JSON.parse((await body(req,4096)).toString());
          if (!['title','course','unit'].every(key=>typeof data[key]==='string' && data[key].trim() && data[key].length<=160) || !/^(video|audio)\/(webm|mp4|ogg)(;.*)?$/.test(data.mime??'')) {send(400,{error:'Metadados inválidos'});return;}
          if(data.uploadId!==undefined && (typeof data.uploadId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(data.uploadId))){send(400,{});return;}
          const id=data.uploadId??randomUUID();
          const existing=db.prepare('SELECT * FROM recordings WHERE id=?').get(id);
          if(existing){
            if(existing.tenant!==tenant||existing.title!==data.title.trim()||existing.course!==data.course.trim()||existing.unit!==data.unit.trim()||existing.mime!==data.mime){send(409,{});return;}
            send(200,{id});return;
          }
          db.prepare('INSERT INTO recordings(id,tenant,title,course,unit,mime,created) VALUES(?,?,?,?,?,?,?)').run(id,tenant,data.title.trim(),data.course.trim(),data.unit.trim(),data.mime,Date.now());
          send(201,{id});return;
        }
        const match=url.pathname.match(/^\/api\/recordings\/([a-f0-9-]{36})(?:\/(chunks|complete|media))?$/);
        if(!match) {send(404,{});return;}
        const [,id,action]=match;
        const item=find(tenant,id);
        if(!item) {send(404,{});return;}
        if(action==='chunks' && req.method==='PUT') {
          const number=Number(url.searchParams.get('number'));
          if(!Number.isSafeInteger(number)||number<0||item.state!=='uploading') {send(409,{});return;}
          const data=await body(req,8*1024*1024);
          if (!data.length) {send(400,{});return;}
          // Serialize the insert and counter change. A retry must contain the exact same bytes.
          db.exec('BEGIN IMMEDIATE');
          try {
            const current=find(tenant,id);
            if(current.state!=='uploading')throw Error('conflict');
            if (number<current.next_chunk) {
              const previous=db.prepare('SELECT data FROM chunks WHERE recording=? AND number=?').get(id,number);
              if(!previous || !Buffer.from(previous.data).equals(data)) throw Error('conflict');
            } else {
              if(number!==current.next_chunk||current.bytes+data.length>1024*1024*1024) throw Error('conflict');
              db.prepare('INSERT INTO chunks VALUES(?,?,?)').run(id,number,data);
              db.prepare('UPDATE recordings SET next_chunk=next_chunk+1,bytes=bytes+? WHERE id=?').run(data.length,id);
            }
            db.exec('COMMIT');
          } catch { db.exec('ROLLBACK');send(409,{});return; }
          send(200,{saved:true});return;
        }
        if(action==='complete' && req.method==='POST') {
          const payload=await body(req,4096);
          const expected=payload.length?JSON.parse(payload.toString()):null;
          const current=find(tenant,id);
          if(!current.bytes || expected && (expected.bytes!==current.bytes || expected.chunks!==current.next_chunk)) {send(409,{});return;}
          const duration = expected?.durationSeconds;
          if (duration !== undefined && (!Number.isFinite(duration) || duration < 0 || duration > 604800)) {send(400,{});return;}
          const asyncProcessing = process.env.MEDIA_ASYNC_PROCESSING === 'true';
          if (asyncProcessing) {
            const now=Date.now();
            db.prepare("UPDATE recordings SET state='processing',duration_seconds=? WHERE id=? AND tenant=?").run(duration??null,id,tenant);
            db.prepare(`INSERT INTO media_jobs(recording,tenant,status,attempts,error,created,updated) VALUES(?,?, 'queued',0,'',?,?)
              ON CONFLICT(recording) DO UPDATE SET status='queued',error='',updated=?`).run(id,tenant,now,now,now);
            send(202,{ready:false,state:'processing'});return;
          }
          db.prepare("UPDATE recordings SET state='ready',duration_seconds=? WHERE id=? AND tenant=?").run(duration??null,id,tenant);
          send(200,{ready:true,state:'ready'});return;
        }
        if(action==='media' && req.method==='GET' && item.state==='ready') {
          await serveMedia(db,req,res,item);return;
        }
        send(405,{});
      } catch { if(!res.headersSent) send(400,{error:'Solicitação inválida ou arquivo acima do limite'});else res.end(); }
    }
  };
}
