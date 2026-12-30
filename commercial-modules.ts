import { randomUUID } from 'node:crypto';

const roles = new Set(['producer', 'admin']);
const clean = (value, max = 255) => String(value ?? '').trim().slice(0, max);
const statuses = {
  affiliates: new Set(['active', 'paused']),
  leads: new Set(['new', 'contacted', 'qualified', 'won', 'lost']),
  contracts: new Set(['pending', 'active', 'expired', 'cancelled']),
  subscriptions: new Set(['active', 'past_due', 'cancelled']),
  refunds: new Set(['requested', 'approved', 'rejected', 'processed', 'cancelled'])
  ,products: new Set(['draft', 'active', 'archived'])
};

export function commercialModules(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS affiliates (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
    commission_bps INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '', product TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new',
    notes TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS contracts (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, customer TEXT NOT NULL, title TEXT NOT NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', starts_at TEXT,
    ends_at TEXT, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, customer TEXT NOT NULL, title TEXT NOT NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0, interval TEXT NOT NULL DEFAULT 'month', status TEXT NOT NULL DEFAULT 'active',
    next_charge TEXT, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS refund_requests (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, customer TEXT NOT NULL, reference TEXT NOT NULL,
    reason TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'requested',
    created INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS affiliate_commissions (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, affiliate_id TEXT NOT NULL,
    payment_reference TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
    commission_cents INTEGER NOT NULL CHECK(commission_cents>=0), status TEXT NOT NULL DEFAULT 'pending',
    created INTEGER NOT NULL, paid_at INTEGER, UNIQUE(tenant,payment_reference)
  );
  CREATE TABLE IF NOT EXISTS commercial_audit (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, resource TEXT NOT NULL, resource_id TEXT NOT NULL,
    from_status TEXT, to_status TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
    sales_url TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
    guarantee_days INTEGER NOT NULL DEFAULT 7, billing_type TEXT NOT NULL DEFAULT 'one_time',
    price_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'BRL',
    terms_enabled INTEGER NOT NULL DEFAULT 0, terms_text TEXT NOT NULL DEFAULT '',
    payment_methods TEXT NOT NULL DEFAULT '[]', details_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'draft', created INTEGER NOT NULL, updated INTEGER NOT NULL
  );`);
  const send = (res, status, data = {}) => res.writeHead(status, {'Content-Type':'application/json'}).end(JSON.stringify(data));
  async function read(req, limit = 8192) {
    const chunks=[]; let size=0;
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw Error('size'); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  }
  const createProduct = (tenant, input = {}) => {
    const data = { ...input };
    data.type = clean(data.type, 40);
    data.title = clean(data.title, 180);
    data.sales_url = clean(data.sales_url, 2048);
    data.description = clean(data.description, 20000);
    data.category = clean(data.category, 120);
    data.guarantee_days = Number(data.guarantee_days ?? 7);
    data.price_cents = Number(data.price_cents ?? 0);
    data.currency = clean(data.currency || 'BRL', 3).toUpperCase();
    data.billing_type = clean(data.billing_type || 'one_time', 30);
    data.terms_enabled = data.terms_enabled ? 1 : 0;
    data.terms_text = clean(data.terms_text, 20000);
    data.payment_methods = JSON.stringify(Array.isArray(data.payment_methods) ? data.payment_methods.slice(0, 20).map(value => clean(value, 40)) : []);
    data.details_json = JSON.stringify(data.details && typeof data.details === 'object' ? data.details : {});
    const resource = { table: 'products', fields: ['type','title','sales_url','description','category','guarantee_days','billing_type','price_cents','currency','terms_enabled','terms_text','payment_methods','details_json','status'], defaults: { sales_url:'', description:'', category:'', guarantee_days:7, billing_type:'one_time', price_cents:0, currency:'BRL', terms_enabled:0, terms_text:'', payment_methods:'[]', details_json:'{}', status:'draft' } };
    const values = resource.fields.map(field => data[field] ?? resource.defaults[field]);
    if (resource.fields.slice(0, 2).some((_, index) => !clean(values[index]))) throw Error('Preencha os campos obrigatórios.');
    if (!['mentoria','curso_online','evento','produto_fisico','arquivo','outros'].includes(data.type) || !Number.isSafeInteger(data.guarantee_days) || data.guarantee_days < 0 || data.guarantee_days > 3650 || !Number.isSafeInteger(data.price_cents) || data.price_cents < 0 || !['one_time','subscription'].includes(data.billing_type) || !['BRL','USD'].includes(data.currency)) throw Error('Dados do produto inválidos.');
    const id = randomUUID();
    const now = Date.now();
    const columns = ['id','tenant',...resource.fields,'created','updated'];
    db.prepare(`INSERT INTO ${resource.table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(id, tenant, ...values, now, now);
    db.prepare('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(), tenant, 'products', id, null, String(values[resource.fields.indexOf('status')]), 'n8n', now);
    return db.prepare(`SELECT * FROM ${resource.table} WHERE tenant=? AND id=?`).get(tenant, id);
  };
  const handle = async function handle(req, res, tenant, role) {
    if (!roles.has(role)) { send(res, 403, {error:'Acesso negado.'}); return true; }
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const action = path.match(/^\/api\/admin\/(subscriptions|refunds)\/([a-f0-9-]{36})\/(activate|past_due|cancel|approve|reject|process)$/);
    if (action && req.method === 'POST') {
      const [, resourceName, id, operation] = action;
      const target = resourceName === 'subscriptions'
        ? { activate:'active', past_due:'past_due', cancel:'cancelled' }[operation]
        : { approve:'approved', reject:'rejected', process:'processed', cancel:'cancelled' }[operation];
      if (!target) { send(res, 400, { error:'Operação inválida.' }); return true; }
      const table = resourceName === 'subscriptions' ? 'subscriptions' : 'refund_requests';
      const row = db.prepare(`SELECT status FROM ${table} WHERE tenant=? AND id=?`).get(tenant,id);
      if (!row) { send(res,404,{error:'Registro não encontrado.'}); return true; }
      const allowed = resourceName === 'subscriptions'
        ? { active: ['past_due','cancelled'], past_due: ['active','cancelled'], cancelled: ['active'] }
        : { requested: ['approved','rejected','cancelled'], approved: ['processed','cancelled'] };
      if (!(allowed[row.status] ?? []).includes(target)) { send(res,409,{error:'Transição de status inválida.'}); return true; }
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`UPDATE ${table} SET status=?${resourceName === 'refunds' ? ',updated=?' : ''} WHERE tenant=? AND id=?`)
          .run(...(resourceName === 'refunds' ? [target,Date.now(),tenant,id] : [target,tenant,id]));
        db.prepare('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created) VALUES(?,?,?,?,?,?,?,?)')
          .run(randomUUID(),tenant,resourceName,id,row.status,target,role,Date.now());
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      send(res,200,db.prepare(`SELECT * FROM ${table} WHERE tenant=? AND id=?`).get(tenant,id)); return true;
    }
    const resources = {
      products: { table:'products', fields:['type','title','sales_url','description','category','guarantee_days','billing_type','price_cents','currency','terms_enabled','terms_text','payment_methods','details_json','status'], defaults:{sales_url:'',description:'',category:'',guarantee_days:7,billing_type:'one_time',price_cents:0,currency:'BRL',terms_enabled:0,terms_text:'',payment_methods:'[]',details_json:'{}',status:'draft'} },
      affiliates: { table:'affiliates', fields:['name','email','commission_bps','status'], defaults:{commission_bps:0,status:'active'} },
      leads: { table:'leads', fields:['name','email','phone','product','status','notes'], defaults:{phone:'',product:'',status:'new',notes:''} },
      contracts: { table:'contracts', fields:['customer','title','amount_cents','status','starts_at','ends_at'], defaults:{amount_cents:0,status:'pending',starts_at:null,ends_at:null} },
      subscriptions: { table:'subscriptions', fields:['customer','title','amount_cents','interval','status','next_charge'], defaults:{amount_cents:0,interval:'month',status:'active',next_charge:null} },
      refunds: { table:'refund_requests', fields:['customer','reference','reason','amount_cents','status'], defaults:{amount_cents:0,status:'requested'} }
    };
    if (path === '/api/admin/commissions' && req.method === 'GET') {
      const rows = db.prepare(`SELECT c.*, a.name AS affiliate_name, a.email AS affiliate_email
        FROM affiliate_commissions c JOIN affiliates a ON a.tenant=c.tenant AND a.id=c.affiliate_id
        WHERE c.tenant=? ORDER BY c.created DESC`).all(tenant);
      send(res, 200, rows); return true;
    }
    const commissionAction = path.match(/^\/api\/admin\/commissions\/([a-f0-9-]{36})\/(approve|pay|cancel)$/);
    if (commissionAction && req.method === 'POST') {
      const [, id, operation] = commissionAction;
      const target = { approve: 'approved', pay: 'paid', cancel: 'cancelled' }[operation];
      const current = db.prepare('SELECT status FROM affiliate_commissions WHERE tenant=? AND id=?').get(tenant, id);
      if (!current) { send(res, 404, { error: 'Comissão não encontrada.' }); return true; }
      const allowed = { pending: ['approved', 'cancelled'], approved: ['paid', 'cancelled'] }[current.status] ?? [];
      if (!allowed.includes(target)) { send(res, 409, { error: 'Transição de comissão inválida.' }); return true; }
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE affiliate_commissions SET status=?,paid_at=? WHERE tenant=? AND id=?').run(target, target === 'paid' ? now : null, tenant, id);
        db.prepare('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(), tenant, 'commissions', id, current.status, target, role, now);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      send(res, 200, db.prepare(`SELECT c.*,a.name AS affiliate_name,a.email AS affiliate_email
        FROM affiliate_commissions c JOIN affiliates a ON a.tenant=c.tenant AND a.id=c.affiliate_id
        WHERE c.tenant=? AND c.id=?`).get(tenant, id)); return true;
    }
    if (path === '/api/admin/commercial-audit' && req.method === 'GET') {
      send(res, 200, db.prepare('SELECT * FROM commercial_audit WHERE tenant=? ORDER BY created DESC LIMIT 200').all(tenant)); return true;
    }
    const match = path.match(/^\/api\/admin\/(products|affiliates|leads|contracts|subscriptions|refunds)(?:\/([a-f0-9-]{36}))?$/);
    if (!match) return false;
    const [, key, id] = match;
    const resource = resources[key];
    if (req.method === 'GET') {
      const rows = id ? db.prepare(`SELECT * FROM ${resource.table} WHERE tenant=? AND id=?`).all(tenant,id) : db.prepare(`SELECT * FROM ${resource.table} WHERE tenant=? ORDER BY created DESC`).all(tenant);
      send(res, 200, rows); return true;
    }
    if (req.method === 'POST') {
      const data = await read(req); if (key === 'products') { data.type = clean(data.type, 40); data.title = clean(data.title, 180); data.sales_url = clean(data.sales_url, 2048); data.description = clean(data.description, 20000); data.category = clean(data.category, 120); data.guarantee_days = Number(data.guarantee_days ?? 7); data.price_cents = Number(data.price_cents ?? 0); data.currency = clean(data.currency || 'BRL', 3).toUpperCase(); data.billing_type = clean(data.billing_type || 'one_time', 30); data.terms_enabled = data.terms_enabled ? 1 : 0; data.terms_text = clean(data.terms_text, 20000); data.payment_methods = JSON.stringify(Array.isArray(data.payment_methods) ? data.payment_methods.slice(0, 20).map(value => clean(value, 40)) : []); data.details_json = JSON.stringify(data.details && typeof data.details === 'object' ? data.details : {}); }
      const now = Date.now(); const newId = id ?? randomUUID();
      const values = resource.fields.map(field => data[field] ?? resource.defaults[field]);
      if (resource.fields.slice(0,2).some((_, index) => !clean(values[index]))) { send(res,400,{error:'Preencha os campos obrigatórios.'}); return true; }
      if (resource.fields.includes('commission_bps') && (!Number.isInteger(Number(data.commission_bps)) || Number(data.commission_bps)<0 || Number(data.commission_bps)>10000)) { send(res,400,{error:'Comissão inválida.'}); return true; }
      if (resource.fields.includes('amount_cents') && (!Number.isSafeInteger(Number(data.amount_cents)) || Number(data.amount_cents)<0)) { send(res,400,{error:'Valor inválido.'}); return true; }
      if (key === 'products' && (!['mentoria','curso_online','evento','produto_fisico','arquivo','outros'].includes(String(data.type)) || !Number.isSafeInteger(data.guarantee_days) || data.guarantee_days < 0 || data.guarantee_days > 3650 || !Number.isSafeInteger(data.price_cents) || data.price_cents < 0 || !['one_time','subscription'].includes(data.billing_type) || !['BRL','USD'].includes(data.currency))) { send(res,400,{error:'Dados do produto inválidos.'}); return true; }
      if (!statuses[key].has(String(values[resource.fields.indexOf('status')]))) { send(res,400,{error:'Status inválido.'}); return true; }
      const withUpdated = key==='leads'||key==='refunds'||key==='products';
      const columns = ['id','tenant',...resource.fields,'created',...(withUpdated?['updated']:[])];
      const params = [newId,tenant,...values,now,...(withUpdated?[now]:[])];
      db.prepare(`INSERT INTO ${resource.table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...params);
      if (resource.fields.includes('status')) db.prepare('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),tenant,key,newId,null,String(values[resource.fields.indexOf('status')]),role,now);
      send(res,201,db.prepare(`SELECT * FROM ${resource.table} WHERE tenant=? AND id=?`).get(tenant,newId)); return true;
    }
    if ((req.method === 'PATCH' || req.method === 'DELETE') && !id) { send(res,400,{error:'Identificador obrigatório.'}); return true; }
    if (req.method === 'PATCH') {
      const data = await read(req); const allowed = resource.fields.filter(field => data[field] !== undefined);
      if (!allowed.length) { send(res,400,{error:'Nenhuma alteração enviada.'}); return true; }
      if ((key === 'subscriptions' || key === 'refunds') && data.status !== undefined) { send(res,409,{error:'Use a ação de ciclo de vida para alterar o status.'}); return true; }
      const values = allowed.map(field => data[field]);
      if (data.status !== undefined && !statuses[key].has(String(data.status))) { send(res,400,{error:'Status inválido.'}); return true; }
      const previousStatus = data.status !== undefined ? db.prepare(`SELECT status FROM ${resource.table} WHERE tenant=? AND id=?`).get(tenant,id)?.status : undefined;
      if (key === 'leads') { allowed.push('updated'); values.push(Date.now()); }
      db.prepare(`UPDATE ${resource.table} SET ${allowed.map(field=>field+'=?').join(',')} WHERE tenant=? AND id=?`).run(...values,tenant,id);
      if (data.status !== undefined && previousStatus !== undefined && String(previousStatus) !== String(data.status)) db.prepare('INSERT INTO commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),tenant,key,id,previousStatus,String(data.status),role,Date.now());
      const row = db.prepare(`SELECT * FROM ${resource.table} WHERE tenant=? AND id=?`).get(tenant,id);
      if (!row) { send(res,404,{error:'Registro não encontrado.'}); return true; }
      send(res,200,row); return true;
    }
    if (req.method === 'DELETE') { db.prepare(`DELETE FROM ${resource.table} WHERE tenant=? AND id=?`).run(tenant,id); send(res,200,{deleted:true}); return true; }
    send(res,405); return true;
  };
  handle.createProduct = createProduct;
  handle.commercialOperation = async (tenant, input = {}) => {
    const resources = new Set(['products','affiliates','leads','contracts','subscriptions','refunds','commissions']);
    const resource = String(input.resource ?? '').trim();
    const method = String(input.method ?? (input.operation ? 'POST' : 'POST')).toUpperCase();
    const id = input.id ? String(input.id).trim() : '';
    const operation = input.operation ? String(input.operation).trim() : '';
    if (!resources.has(resource) || !['GET','POST','PATCH'].includes(method)) throw Object.assign(new Error('Operação comercial inválida.'), { statusCode: 400 });
    if (operation && (!id || !['subscriptions','refunds','commissions'].includes(resource))) throw Object.assign(new Error('Ação comercial inválida.'), { statusCode: 400 });
    const path = operation
      ? `/api/admin/${resource}/${id}/${operation}`
      : `/api/admin/${resource}${id ? `/${id}` : ''}`;
    const payload = method === 'GET' ? '' : JSON.stringify(input.data && typeof input.data === 'object' ? input.data : {});
    const req = { url: path, method, headers: {}, async *[Symbol.asyncIterator]() { if (payload) yield Buffer.from(payload); } };
    let status = 200; let body = '';
    const res = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; return this; }, setHeader() {}, end(value = '') { body += String(value); } };
    await handle(req, res, tenant, 'producer');
    let parsed = null; try { parsed = body ? JSON.parse(body) : null; } catch { parsed = { raw: body }; }
    if (status >= 400) throw Object.assign(new Error(parsed?.error ?? 'Operação comercial recusada.'), { statusCode: status });
    return parsed;
  };
  return handle;
}
