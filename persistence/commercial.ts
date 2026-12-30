import { randomUUID } from 'node:crypto';

const statuses = {
  products: new Set(['draft','active','archived']),
  affiliates: new Set(['active', 'paused']), leads: new Set(['new', 'contacted', 'qualified', 'won', 'lost']),
  contracts: new Set(['pending', 'active', 'expired', 'cancelled']), subscriptions: new Set(['active', 'past_due', 'cancelled']),
  refunds: new Set(['requested', 'approved', 'rejected', 'processed', 'cancelled'])
};
const nullableDateFields = new Set(['starts_at', 'ends_at', 'next_charge']);
const requiredFields = {
  products: ['type','title'],
  affiliates: ['name', 'email'], leads: ['name', 'email'], contracts: ['customer', 'title'],
  subscriptions: ['customer', 'title'], refunds: ['customer', 'reference', 'reason']
};

function validateCommercialData(resource, data, fields) {
  for (const field of requiredFields[resource] ?? []) {
    if (data[field] !== undefined && !String(data[field]).trim()) throw new Error('Preencha os campos obrigatórios.');
  }
  for (const field of ['amount_cents', 'commission_bps']) {
    if (data[field] !== undefined && (!Number.isSafeInteger(Number(data[field])) || Number(data[field]) < 0 || (field === 'commission_bps' && Number(data[field]) > 10000))) {
      throw new Error(field === 'commission_bps' ? 'Comissão inválida.' : 'Valor inválido.');
    }
  }
  for (const field of nullableDateFields) {
    if (data[field] !== undefined && data[field] !== null && data[field] !== '' && !Number.isFinite(Date.parse(String(data[field])))) throw new Error('Data inválida.');
  }
  if (data.status !== undefined && !statuses[resource].has(String(data.status))) throw new Error('Status inválido.');
  if (data.email !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(data.email))) throw new Error('E-mail inválido.');
  return fields;
}

export class PostgresCommercial {
  private database;
  constructor(database) { this.database = database; }

  async module(tenant, resource, method, id, data = {}) {
    const config = {
      products: ['products', ['type','title','sales_url','description','category','guarantee_days','billing_type','price_cents','currency','terms_enabled','terms_text','payment_methods','details_json','status']],
      affiliates: ['affiliates', ['name','email','commission_bps','status']],
      leads: ['leads', ['name','email','phone','product','status','notes']],
      contracts: ['contracts', ['customer','title','amount_cents','status','starts_at','ends_at']],
      subscriptions: ['subscriptions', ['customer','title','amount_cents','interval','status','next_charge']],
      refunds: ['refund_requests', ['customer','reference','reason','amount_cents','status']]
    }[resource];
    if (!config) return null;
    const [table, fields] = config;
    return this.database.transaction(tenant, async connection => {
      if (method === 'GET') return (await connection.query(id ? `SELECT * FROM ${table} WHERE tenant=$1 AND id=$2` : `SELECT * FROM ${table} WHERE tenant=$1 ORDER BY created_at DESC`, id ? [tenant,id] : [tenant])).rows;
      if (method === 'DELETE') { await connection.query(`DELETE FROM ${table} WHERE tenant=$1 AND id=$2`, [tenant,id]); return {deleted:true}; }
      if (method === 'POST') {
        if (resource === 'products') { data.payment_methods = JSON.stringify(Array.isArray(data.payment_methods) ? data.payment_methods : []); data.details_json = JSON.stringify(data.details && typeof data.details === 'object' ? data.details : {}); data.guarantee_days = Number(data.guarantee_days ?? 7); data.price_cents = Number(data.price_cents ?? 0); data.terms_enabled = data.terms_enabled ? true : false; data.currency = String(data.currency || 'BRL').toUpperCase(); data.billing_type = String(data.billing_type || 'one_time'); if (!['mentoria','curso_online','evento','produto_fisico','arquivo','outros'].includes(String(data.type)) || !['one_time','subscription'].includes(data.billing_type) || !['BRL','USD'].includes(data.currency) || !Number.isSafeInteger(data.guarantee_days) || data.guarantee_days < 0 || !Number.isSafeInteger(data.price_cents) || data.price_cents < 0) throw new Error('Dados do produto inválidos.'); }
        validateCommercialData(resource, data, fields);
        const newId = id ?? randomUUID(); const values = fields.map(field => {
          if (data[field] !== undefined) return nullableDateFields.has(field) && data[field] === '' ? null : data[field];
          if (nullableDateFields.has(field)) return null;
          if (field === 'status') return resource === 'leads' ? 'new' : resource === 'refunds' ? 'requested' : resource === 'contracts' ? 'pending' : resource === 'affiliates' ? 'active' : 'active';
          if (field === 'interval') return 'month';
          if (field === 'guarantee_days') return 7;
          if (field === 'currency') return 'BRL';
          if (field === 'billing_type') return 'one_time';
          if (field === 'terms_enabled') return false;
          if (field === 'payment_methods') return '[]';
          if (field === 'details_json') return '{}';
          return field.includes('amount') || field.includes('commission') ? 0 : '';
        });
        const status = values[fields.indexOf('status')]; if (!statuses[resource].has(String(status))) throw new Error('Status inválido.');
        const columns = ['id','tenant',...fields];
        const created = (await connection.query(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`, [newId,tenant,...values])).rows[0];
        if (fields.includes('status')) await connection.query('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(),tenant,resource,newId,null,created.status,'producer']);
        return created;
      }
      validateCommercialData(resource, data, fields);
      const allowed = fields.filter(field => data[field] !== undefined); if (!allowed.length) throw new Error('Nenhuma alteração enviada.');
      if ((resource === 'subscriptions' || resource === 'refunds') && data.status !== undefined) throw Object.assign(new Error('Use a ação de ciclo de vida para alterar o status.'), { statusCode: 409 });
      const previous = data.status !== undefined ? (await connection.query(`SELECT status FROM ${table} WHERE tenant=$1 AND id=$2`, [tenant,id])).rows[0]?.status : undefined;
      const values = allowed.map(field => data[field]);
      if (resource === 'leads' || resource === 'refunds') { allowed.push('updated_at'); values.push(new Date()); }
      const result = await connection.query(`UPDATE ${table} SET ${allowed.map((field,index)=>field+'=$'+(index+1)).join(',')} WHERE tenant=$${values.length+1} AND id=$${values.length+2} RETURNING *`, [...values,tenant,id]);
      if (!result.rows[0]) throw new Error('Registro não encontrado.');
      if (data.status !== undefined && previous !== undefined && String(previous) !== String(data.status)) await connection.query('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(),tenant,resource,id,previous,data.status,'producer']);
      return result.rows[0];
    });
  }

  async limits(tenant) {
    return this.database.transaction(tenant, async connection => {
      const existing = (await connection.query('SELECT tenant,storage_bytes,updated_at FROM tenant_limits WHERE tenant=$1', [tenant])).rows[0];
      if (existing) return existing;
      return (await connection.query(`INSERT INTO tenant_limits(tenant) VALUES($1)
        RETURNING tenant,storage_bytes,updated_at`, [tenant])).rows[0];
    });
  }

  async setLimits(tenant, storageBytes) {
    if (!Number.isSafeInteger(storageBytes) || storageBytes < 0) throw new Error('Limite inválido.');
    return this.database.transaction(tenant, async connection =>
      (await connection.query(`INSERT INTO tenant_limits(tenant,storage_bytes,updated_at)
        VALUES($1,$2,now()) ON CONFLICT(tenant) DO UPDATE SET storage_bytes=EXCLUDED.storage_bytes,
        updated_at=now() RETURNING tenant,storage_bytes,updated_at`,
        [tenant, storageBytes])).rows[0]);
  }

  async usage(tenant) {
    return this.database.transaction(tenant, async connection => {
      const totals = (await connection.query(`SELECT
        COALESCE((SELECT SUM(bytes) FROM recordings WHERE tenant=$1),0) +
        COALESCE((SELECT SUM(bytes) FROM attachments WHERE tenant=$1),0) AS bytes,
        COALESCE((SELECT SUM(duration_seconds) FROM recordings WHERE tenant=$1 AND state='ready'),0) AS seconds`, [tenant])).rows[0];
      const storage = totals.bytes;
      const minutes = Math.ceil(Number(totals.seconds) / 60);
      await connection.query(`INSERT INTO usage_daily(tenant,day,storage_bytes,video_minutes)
        VALUES($1,current_date,$2,$3) ON CONFLICT(tenant,day) DO UPDATE SET storage_bytes=EXCLUDED.storage_bytes,video_minutes=EXCLUDED.video_minutes`, [tenant, storage, minutes]);
      return (await connection.query('SELECT day,storage_bytes,video_minutes FROM usage_daily WHERE tenant=$1 ORDER BY day DESC LIMIT 365', [tenant])).rows;
    });
  }

  async billingSettings(tenant) {
    return this.database.transaction(tenant, async connection => {
      const existing = (await connection.query('SELECT * FROM billing_settings WHERE tenant=$1', [tenant])).rows[0];
      if (existing) return existing;
      return (await connection.query('INSERT INTO billing_settings(tenant) VALUES($1) RETURNING *', [tenant])).rows[0];
    });
  }

  async setBillingSettings(tenant, data) {
    if (![data.pixMinutes, data.cardMinutes, data.boletoDays].every(value => Number.isSafeInteger(value) && value >= 0) || String(data.supportPhone ?? '').length > 40) throw new Error('Configuração de cobrança inválida.');
    return this.database.transaction(tenant, async connection => (await connection.query(`INSERT INTO billing_settings(tenant,pix_minutes,card_minutes,boleto_days,support_phone,updated_at)
      VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(tenant) DO UPDATE SET pix_minutes=EXCLUDED.pix_minutes,card_minutes=EXCLUDED.card_minutes,boleto_days=EXCLUDED.boleto_days,support_phone=EXCLUDED.support_phone,updated_at=now() RETURNING *`,
      [tenant, data.pixMinutes, data.cardMinutes, data.boletoDays, String(data.supportPhone ?? '')])).rows[0]);
  }

  async dueBilling(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query(`SELECT id,tenant,customer AS email,title,amount_cents,status,next_charge
      FROM subscriptions WHERE tenant=$1 AND status IN ('active','past_due')
      AND (next_charge IS NULL OR next_charge <= current_date) ORDER BY next_charge,id`, [tenant])).rows);
  }

  async payment(tenant, data) {
    if (!data || typeof data.provider !== 'string' || typeof data.externalId !== 'string' || typeof data.eventType !== 'string' ||
      !data.provider || !data.externalId || !data.eventType || data.provider.length > 80 || data.externalId.length > 255 || data.eventType.length > 120) throw new Error('Evento de pagamento inválido.');
    return this.database.transaction(tenant, async connection => {
      const existing = (await connection.query('SELECT id,status FROM payment_events WHERE provider=$1 AND external_id=$2', [data.provider, data.externalId])).rows[0];
      if (existing) return { id: existing.id, status: existing.status, duplicate: true };
      const id = randomUUID();
      await connection.query(`INSERT INTO payment_events(id,tenant,provider,external_id,event_type,payload)
        VALUES($1,$2,$3,$4,$5,$6::jsonb)`, [id, tenant, data.provider, data.externalId, data.eventType, JSON.stringify(data.payload ?? data)]);
      return { id, status: 'received', duplicate: false };
    });
  }

  async history(tenant) {
    return this.database.transaction(tenant, async connection => {
      const rows = (await connection.query(`SELECT external_id AS reference,event_type AS type,status,payload,created_at
        FROM payment_events WHERE tenant=$1 ORDER BY created_at DESC,id DESC LIMIT 200`, [tenant])).rows;
      return rows.map(row => ({
        reference: row.reference,
        type: row.type,
        status: row.status,
        created_at: row.created_at,
        amount_cents: Number(row.payload?.amount_cents ?? row.payload?.centavos ?? 0) || 0,
        customer: String(row.payload?.email ?? row.payload?.customer_email ?? ''),
        title: String(row.payload?.title ?? row.payload?.titulo ?? '')
      }));
    });
  }

  async commissions(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query(`
      SELECT c.*, a.name AS affiliate_name, a.email AS affiliate_email
      FROM affiliate_commissions c
      JOIN affiliates a ON a.tenant=c.tenant AND a.id=c.affiliate_id
      WHERE c.tenant=$1 ORDER BY c.created_at DESC`, [tenant])).rows);
  }

  async transitionCommission(tenant, id, operation, actor = 'producer') {
    const target = { approve: 'approved', pay: 'paid', cancel: 'cancelled' }[operation];
    if (!target) throw new Error('Operação inválida.');
    return this.database.transaction(tenant, async connection => {
      const current = (await connection.query('SELECT status FROM affiliate_commissions WHERE tenant=$1 AND id=$2 FOR UPDATE', [tenant, id])).rows[0];
      if (!current) return null;
      const allowed = { pending: ['approved', 'cancelled'], approved: ['paid', 'cancelled'] }[current.status] ?? [];
      if (!allowed.includes(target)) throw Object.assign(new Error('Transição de comissão inválida.'), { statusCode: 409 });
      const updated = (await connection.query(`UPDATE affiliate_commissions SET status=$1,paid_at=${target === 'paid' ? 'now()' : 'NULL'}
        WHERE tenant=$2 AND id=$3 RETURNING *`, [target, tenant, id])).rows[0];
      await connection.query('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), tenant, 'commissions', id, current.status, target, actor]);
      return updated;
    });
  }

  async audit(tenant) {
    return this.database.transaction(tenant, async connection => (await connection.query('SELECT * FROM commercial_audit WHERE tenant=$1 ORDER BY created_at DESC LIMIT 200', [tenant])).rows);
  }

  async report(tenant) {
    return this.database.transaction(tenant, async connection => {
      const one = async (sql, values=[]) => (await connection.query(sql, values)).rows;
      const paid = (await one("SELECT COUNT(*)::int AS count,COALESCE(SUM(COALESCE(NULLIF(payload->>'amount_cents','')::bigint,NULLIF(payload->>'centavos','')::bigint,0)),0)::bigint AS amount FROM payment_events WHERE tenant=$1 AND status='processed' AND event_type IN ('payment','payment.approved')", [tenant]))[0];
      const pending = (await one("SELECT COUNT(*)::int AS count FROM payment_events WHERE tenant=$1 AND status='received'", [tenant]))[0];
      const commissions = (await one("SELECT COUNT(*)::int AS count,COALESCE(SUM(commission_cents),0)::bigint AS amount FROM affiliate_commissions WHERE tenant=$1 AND status IN ('pending','approved')", [tenant]))[0];
      return { paid:{count:Number(paid.count),amount_cents:Number(paid.amount)}, pending_events:Number(pending.count), commissions:{count:Number(commissions.count),amount_cents:Number(commissions.amount)}, leads:await one('SELECT status,COUNT(*)::int AS count FROM leads WHERE tenant=$1 GROUP BY status',[tenant]), subscriptions:(await one("SELECT COUNT(*)::int AS count,COALESCE(SUM(amount_cents),0)::bigint AS amount FROM subscriptions WHERE tenant=$1 AND status='active'",[tenant]))[0], refunds:await one('SELECT status,COUNT(*)::int AS count,COALESCE(SUM(amount_cents),0)::bigint AS amount FROM refund_requests WHERE tenant=$1 GROUP BY status',[tenant]) };
    });
  }

  async transition(tenant, resource, id, operation, actor = 'producer') {
    const target = resource === 'subscriptions'
      ? { activate:'active', past_due:'past_due', cancel:'cancelled' }[operation]
      : resource === 'refunds'
        ? { approve:'approved', reject:'rejected', process:'processed', cancel:'cancelled' }[operation]
        : null;
    if (!target) throw new Error('Operação inválida.');
    const table = resource === 'subscriptions' ? 'subscriptions' : 'refund_requests';
    return this.database.transaction(tenant, async connection => {
      const current = (await connection.query(`SELECT status FROM ${table} WHERE tenant=$1 AND id=$2 FOR UPDATE`, [tenant,id])).rows[0];
      if (!current) return null;
      const allowed = resource === 'subscriptions'
        ? { active: ['past_due','cancelled'], past_due: ['active','cancelled'], cancelled: ['active'] }
        : { requested: ['approved','rejected','cancelled'], approved: ['processed','cancelled'] };
      if (!(allowed[current.status] ?? []).includes(target)) throw Object.assign(new Error('Transição de status inválida.'), { statusCode: 409 });
      const updated = (await connection.query(`UPDATE ${table} SET status=$1${resource === 'refunds' ? ',updated_at=now()' : ''} WHERE tenant=$2 AND id=$3 RETURNING *`, [target,tenant,id])).rows[0];
      await connection.query('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(),tenant,resource,id,current.status,target,actor]);
      return updated;
    });
  }

  async processPayments(tenant) {
    return this.database.transaction(tenant, async connection => {
      const events = (await connection.query(`SELECT id,event_type,external_id,payload FROM payment_events
        WHERE tenant=$1 AND status='received' ORDER BY created_at,id LIMIT 100`, [tenant])).rows;
      const accepted = new Set(['payment','payment.approved','refund','refund.created','cancel','subscription.cancelled']);
      let processed = 0, ignored = 0;
      for (const event of events) {
        const status = accepted.has(event.event_type) ? 'processed' : 'ignored';
        await connection.query('UPDATE payment_events SET status=$1 WHERE tenant=$2 AND id=$3', [status, tenant, event.id]);
        if (status === 'processed') {
          processed++;
          const payload = event.payload ?? {};
          const affiliateId = String(payload.affiliate_id ?? '');
          const amount = Math.max(0, Math.round(Number(payload.amount_cents ?? payload.centavos ?? 0)));
          if (['payment','payment.approved'].includes(event.event_type) && affiliateId && amount) {
            const affiliate = (await connection.query("SELECT id,commission_bps FROM affiliates WHERE tenant=$1 AND id=$2 AND status='active'", [tenant, affiliateId])).rows[0];
            if (affiliate) {
              const commission = Math.floor(amount * Number(affiliate.commission_bps) / 10000);
              await connection.query(`INSERT INTO affiliate_commissions(id,tenant,affiliate_id,payment_reference,amount_cents,commission_cents,status)
                VALUES($1,$2,$3,$4,$5,$6,'pending') ON CONFLICT(tenant,payment_reference) DO NOTHING`,
                [randomUUID(), tenant, affiliate.id, event.external_id, amount, commission]);
            }
          }
        } else ignored++;
      }
      return { processed, ignored };
    });
  }
}
