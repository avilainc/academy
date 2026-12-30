import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createPaymentThroughN8n } from './n8n.ts';
import { mercadoPagoWebhook } from './payment-webhooks.ts';

export function commercialCatalog(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS academy_limits (
    tenant TEXT PRIMARY KEY, storage_bytes INTEGER NOT NULL DEFAULT 10737418240,
    video_minutes INTEGER NOT NULL DEFAULT 10000, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS usage_daily (
    tenant TEXT NOT NULL, day TEXT NOT NULL, storage_bytes INTEGER NOT NULL DEFAULT 0,
    video_minutes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(tenant,day)
  );
  CREATE TABLE IF NOT EXISTS payment_events (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, provider TEXT NOT NULL, external_id TEXT NOT NULL,
    event_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'received', payload TEXT NOT NULL, created INTEGER NOT NULL,
    UNIQUE(provider,external_id)
  );
  CREATE TABLE IF NOT EXISTS billing_settings (
    tenant TEXT PRIMARY KEY, pix_minutes INTEGER NOT NULL DEFAULT 60,
    card_minutes INTEGER NOT NULL DEFAULT 30, boleto_days INTEGER NOT NULL DEFAULT 3,
    support_phone TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS affiliate_commissions (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, affiliate_id TEXT NOT NULL,
    payment_reference TEXT NOT NULL, amount_cents INTEGER NOT NULL,
    commission_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    created INTEGER NOT NULL, paid_at INTEGER, UNIQUE(tenant,payment_reference)
  );`);
  const send=(res,status,data={})=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
  async function read(req,limit){const parts=[];let size=0;for await(const part of req){size+=part.length;if(size>limit)throw Error('size');parts.push(part);}return JSON.parse(Buffer.concat(parts).toString());}
  async function readRaw(req,limit){const parts=[];let size=0;for await(const part of req){size+=part.length;if(size>limit)throw Error('size');parts.push(part);}return Buffer.concat(parts);}
  const processPayments = tenant => {
    const events=db.prepare("SELECT id,event_type FROM payment_events WHERE tenant=? AND status='received' ORDER BY created,id LIMIT 100").all(tenant);
    const accepted=new Set(['payment','payment.approved','refund','refund.created','cancel','subscription.cancelled']);
    const update=db.prepare('UPDATE payment_events SET status=? WHERE tenant=? AND id=?');
    let processed=0,ignored=0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for(const event of events){
        const status=accepted.has(event.event_type)?'processed':'ignored'; update.run(status,tenant,event.id);
        if(status==='processed'){
          processed++;
          const payload=JSON.parse(db.prepare('SELECT payload FROM payment_events WHERE tenant=? AND id=?').get(tenant,event.id).payload||'{}');
          const affiliateId=String(payload.affiliate_id??''); const amount=Math.max(0,Math.round(Number(payload.amount_cents??payload.centavos??0)));
          if(['payment','payment.approved'].includes(event.event_type)&&affiliateId&&amount){
            const affiliate=db.prepare("SELECT id,commission_bps FROM affiliates WHERE tenant=? AND id=? AND status='active'").get(tenant,affiliateId);
            if(affiliate){const commission=Math.floor(amount*Number(affiliate.commission_bps)/10000);db.prepare(`INSERT OR IGNORE INTO affiliate_commissions(id,tenant,affiliate_id,payment_reference,amount_cents,commission_cents,status,created) VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),tenant,affiliate.id,String(payload.external_id??payload.reference??event.id),amount,commission,'pending',Date.now());}
          }
        } else ignored++;
      }
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK'); throw error; }
    return {processed,ignored};
  };
  const handle = async function handle(req,res,tenant,role){
    const url=new URL(req.url,'http://localhost');
    try {
      if(url.pathname==='/api/admin/limits') {
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        if(req.method==='GET'){let row=db.prepare('SELECT tenant,storage_bytes,updated FROM academy_limits WHERE tenant=?').get(tenant);if(!row){db.prepare('INSERT INTO academy_limits VALUES(?,?,?,?)').run(tenant,10737418240,0,Date.now());row=db.prepare('SELECT tenant,storage_bytes,updated FROM academy_limits WHERE tenant=?').get(tenant);}send(res,200,row);return;}
        if(req.method!=='PATCH'){send(res,405);return;}
        const d=await read(req,4096);if(!Number.isSafeInteger(d.storageBytes)||d.storageBytes<0){send(res,400);return;}
        db.prepare(`INSERT INTO academy_limits VALUES(?,?,?,?) ON CONFLICT(tenant) DO UPDATE SET storage_bytes=excluded.storage_bytes,updated=excluded.updated`).run(tenant,d.storageBytes,0,Date.now());send(res,200,{saved:true,storage_bytes:d.storageBytes});return;
      }
      if(url.pathname==='/api/admin/usage'&&req.method==='GET'){
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        const day=new Date().toISOString().slice(0,10);
        const totals=db.prepare('SELECT COALESCE((SELECT SUM(bytes) FROM recordings WHERE tenant=?),(0)) + COALESCE((SELECT SUM(bytes) FROM attachments a JOIN lessons l ON l.id=a.lesson_id JOIN modules m ON m.id=l.module_id JOIN courses c ON c.id=m.course_id WHERE c.tenant=?),(0)) AS bytes, COALESCE((SELECT SUM(duration_seconds) FROM recordings WHERE tenant=? AND state=\'ready\'),0) AS seconds').get(tenant,tenant,tenant);
        const storage=Number(totals.bytes); const minutes=Math.ceil(Number(totals.seconds)/60);
        db.prepare(`INSERT INTO usage_daily(tenant,day,storage_bytes,video_minutes) VALUES(?,?,?,?)
          ON CONFLICT(tenant,day) DO UPDATE SET storage_bytes=excluded.storage_bytes,video_minutes=excluded.video_minutes`).run(tenant,day,storage,minutes);
        send(res,200,db.prepare('SELECT * FROM usage_daily WHERE tenant=? ORDER BY day DESC LIMIT 365').all(tenant));return;
      }
      if(url.pathname==='/api/admin/billing-settings') {
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        if(req.method==='GET'){let row=db.prepare('SELECT * FROM billing_settings WHERE tenant=?').get(tenant);if(!row){db.prepare('INSERT INTO billing_settings(tenant,updated) VALUES(?,?)').run(tenant,Date.now());row=db.prepare('SELECT * FROM billing_settings WHERE tenant=?').get(tenant);}send(res,200,row);return;}
        if(req.method!=='PATCH'){send(res,405);return;}
        const d=await read(req,4096);if(!Number.isSafeInteger(d.pixMinutes)||d.pixMinutes<0||!Number.isSafeInteger(d.cardMinutes)||d.cardMinutes<0||!Number.isSafeInteger(d.boletoDays)||d.boletoDays<0||String(d.supportPhone??'').length>40){send(res,400);return;}
        db.prepare(`INSERT INTO billing_settings VALUES(?,?,?,?,?,?) ON CONFLICT(tenant) DO UPDATE SET pix_minutes=excluded.pix_minutes,card_minutes=excluded.card_minutes,boleto_days=excluded.boleto_days,support_phone=excluded.support_phone,updated=excluded.updated`).run(tenant,d.pixMinutes,d.cardMinutes,d.boletoDays,String(d.supportPhone??''),Date.now());send(res,200,{saved:true});return;
      }
      const subscriptionCharge = url.pathname.match(/^\/api\/admin\/subscriptions\/([a-f0-9-]{36})\/charge$/);
      if (subscriptionCharge && req.method === 'POST') {
        if (!['producer','admin'].includes(role)) { send(res,403); return; }
        const subscription = db.prepare("SELECT id,title,customer,amount_cents,status FROM subscriptions WHERE tenant=? AND id=?").get(tenant, subscriptionCharge[1]);
        if (!subscription) { send(res,404,{error:'Assinatura não encontrada.'}); return; }
        if (!['active','past_due'].includes(subscription.status)) { send(res,409,{error:'A assinatura não está disponível para cobrança.'}); return; }
        try {
          const result = await createPaymentThroughN8n({title: subscription.title, centavos: Number(subscription.amount_cents), reference: `subscription:${subscription.id}`, email: subscription.customer});
          send(res,200,result);
        } catch (error) { send(res,error.statusCode??502,{error:error.message}); }
        return;
      }
      if(url.pathname==='/api/webhooks/payments'&&req.method==='POST'){
        const raw=await readRaw(req,1024*1024);
        const secret=process.env.PAYMENTS_WEBHOOK_SECRET;
        if (!secret && process.env.ACADEMY_STORAGE === 'postgres') { send(res,503,{error:'Webhook de pagamentos não configurado com assinatura.'}); return; }
        if(secret){const supplied=String(req.headers['x-academy-signature']??'').trim().toLowerCase();const expected=createHmac('sha256',secret).update(raw).digest('hex');const a=Buffer.from(supplied,'utf8');const b=Buffer.from(expected,'utf8');if(a.length!==b.length||!timingSafeEqual(a,b)){send(res,401,{error:'Assinatura inválida'});return;}}
        const d=JSON.parse(raw.toString());if(typeof d.provider!=='string'||typeof d.externalId!=='string'||typeof d.eventType!=='string'||!d.provider||!d.externalId||!d.eventType){send(res,400);return;}
        const existing=db.prepare('SELECT id,status FROM payment_events WHERE provider=? AND external_id=?').get(d.provider,d.externalId);if(existing){send(res,200,{id:existing.id,duplicate:true,status:existing.status});return;}
        const id=randomUUID();db.prepare('INSERT INTO payment_events VALUES(?,?,?,?,?,?,?,?)').run(id,tenant,d.provider,d.externalId,d.eventType,'received',JSON.stringify(d.payload??d),Date.now());send(res,202,{id,status:'received'});return;
      }
      if(url.pathname==='/api/webhooks/mercadopago'&&req.method==='POST'){
        try {
          const d=await mercadoPagoWebhook(req);
          const existing=db.prepare('SELECT id,status FROM payment_events WHERE provider=? AND external_id=?').get(d.provider,d.externalId);
          if(existing){send(res,200,{id:existing.id,duplicate:true,status:existing.status});return;}
          const id=randomUUID();db.prepare('INSERT INTO payment_events VALUES(?,?,?,?,?,?,?,?)').run(id,tenant,d.provider,d.externalId,d.eventType,'received',JSON.stringify(d.payload??d),Date.now());send(res,202,{id,status:'received'});return;
        } catch (error) { send(res,error.statusCode ?? 400,{error:error.message}); return; }
      }
      if(url.pathname==='/api/admin/payments/history'&&req.method==='GET'){
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        res.setHeader('Cache-Control','no-store');
        const rows = db.prepare(`SELECT external_id AS reference,event_type AS type,status,payload,created AS created_at
          FROM payment_events WHERE tenant=? ORDER BY created DESC,id DESC LIMIT 200`).all(tenant);
        send(res,200,rows.map(row => {
          let payload = {};
          try { payload = JSON.parse(row.payload); } catch {}
          return {
            reference: row.reference,
            type: row.type,
            status: row.status,
            created_at: row.created_at,
            amount_cents: Number(payload.amount_cents ?? payload.centavos ?? 0) || 0,
            customer: String(payload.email ?? payload.customer_email ?? ''),
            title: String(payload.title ?? payload.titulo ?? '')
          };
        }));return;
      }
      if(url.pathname==='/api/admin/commercial-report'&&req.method==='GET'){
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        const paid=db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(CAST(COALESCE(json_extract(payload,'$.amount_cents'),json_extract(payload,'$.centavos'),0) AS INTEGER)),0) AS amount FROM payment_events WHERE tenant=? AND status='processed' AND event_type IN ('payment','payment.approved')").get(tenant);
        const pending=db.prepare("SELECT COUNT(*) AS count FROM payment_events WHERE tenant=? AND status='received'").get(tenant);
        const commissions=db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(commission_cents),0) AS amount FROM affiliate_commissions WHERE tenant=? AND status IN ('pending','approved')").get(tenant);
        const leads=db.prepare('SELECT status,COUNT(*) AS count FROM leads WHERE tenant=? GROUP BY status').all(tenant);
        const subscriptions=db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(amount_cents),0) AS amount FROM subscriptions WHERE tenant=? AND status='active'").get(tenant);
        const refunds=db.prepare("SELECT status,COUNT(*) AS count,COALESCE(SUM(amount_cents),0) AS amount FROM refund_requests WHERE tenant=? GROUP BY status").all(tenant);
        send(res,200,{paid:{count:Number(paid.count),amount_cents:Number(paid.amount)},pending_events:Number(pending.count),commissions:{count:Number(commissions.count),amount_cents:Number(commissions.amount)},leads,subscriptions:{count:Number(subscriptions.count),amount_cents:Number(subscriptions.amount)},refunds});return;
      }
      if(url.pathname==='/api/admin/payments/process'&&req.method==='POST'){
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        send(res,200,processPayments(tenant));return;
      }
      if(url.pathname==='/api/admin/payments/create'&&req.method==='POST'){
        if(!['producer','admin'].includes(role)){send(res,403);return;}
        const d=await read(req,8192);send(res,200,await createPaymentThroughN8n({title:d.title,centavos:d.centavos,reference:d.reference,email:d.email}));return;
      }
      send(res,404);
    } catch {if(!res.headersSent)send(res,400,{error:'Dados inválidos'});}
  };
  handle.dueBilling = tenant => db.prepare(`SELECT id,tenant,customer AS email,title,amount_cents,status,next_charge
    FROM subscriptions WHERE tenant=? AND status IN ('active','past_due')
    AND (next_charge IS NULL OR next_charge <= date('now')) ORDER BY next_charge,id`).all(tenant);
  handle.processPayments = processPayments;
  return handle;
}
