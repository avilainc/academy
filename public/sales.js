const titles = {
  dashboard: 'Dashboard',
  sales: 'Minhas vendas',
  products: 'Produtos',
  subscriptions: 'Assinaturas',
  contracts: 'Contratos',
  affiliates: 'Afiliações',
  leads: 'Lista de leads',
  refunds: 'Reembolso e cancelamento',
  audit: 'Auditoria',
  settings: 'Configurações de cobrança'
};
const byId = id => document.getElementById(id);
const labels = { received: 'Recebido', processed: 'Processado', ignored: 'Ignorado' };
const formatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const filters = byId('payment-filters');
const refresh = byId('refresh-events');
const processButton = byId('process-events');
const newCharge = byId('new-charge');
const dialog = byId('charge-dialog');
const form = byId('sales-charge');
const status = byId('event-status');
const auditFilters = byId('audit-filters');
const auditStatus = byId('audit-status');
let auditEvents = [];
let events = null;
const moduleViews = {
  products: ['products', ['type','title','category','price_cents','billing_type','status','created']],
  subscriptions: ['subscriptions', ['id','customer','title','amount_cents','next_charge','status']],
  contracts: ['contracts', ['id','title','customer','amount_cents','created','status']],
  affiliates: ['affiliates', ['id','name','email','commission_bps','status']],
  leads: ['leads', ['id','name','email','product','updated','status']],
  refunds: ['refunds', ['reason','created','customer','reference','amount_cents','updated','status']]
};

function activate() {
  const requested = location.hash.slice(1);
  const view = Object.hasOwn(titles, requested) ? requested : 'dashboard';
  for (const link of document.querySelectorAll('.sales-link')) {
    const active = link.dataset.view === view;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll('.sales-view')) {
    panel.classList.toggle('active', panel.dataset.viewPanel === view);
  }
  byId('sales-title').textContent = titles[view];
}

function renderEvents() {
  if (!events) return;
  const data = new FormData(filters);
  const query = data.get('reference').trim().toLowerCase();
  const state = data.get('status');
  const from = data.get('from') ? new Date(`${data.get('from')}T00:00:00`) : null;
  const to = data.get('to') ? new Date(`${data.get('to')}T23:59:59.999`) : null;
  const matches = events.filter(event =>
    event.reference.toLowerCase().includes(query) && (!state || event.status === state) &&
    (!from || new Date(event.created_at) >= from) && (!to || new Date(event.created_at) <= to));
  const rows = matches.map(event => {
    const row = document.createElement('tr');
    const date = new Date(event.created_at);
    for (const value of [
      event.reference,
      event.customer || 'Não informado',
      event.title || 'Não informado',
      event.amount_cents > 0 ? money(event.amount_cents) : 'Indisponível',
      event.type,
      formatter.format(date),
      labels[event.status] ?? event.status
    ]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  byId('payment-events').replaceChildren(...rows);
  status.textContent = matches.length ? `${matches.length} de ${events.length} eventos` : 'Nenhum evento encontrado.';
  updateDashboard();
  renderCommercialViews();
}

function renderAudit() {
  if (!auditFilters) return;
  const data = new FormData(auditFilters);
  const query = String(data.get('query') || '').trim().toLowerCase();
  const resource = String(data.get('resource') || '');
  const matches = auditEvents.filter(item => (!resource || item.resource === resource) && (!query || [item.resource, item.resource_id, item.actor, item.from_status, item.to_status].some(value => String(value ?? '').toLowerCase().includes(query))));
  const body = byId('audit-events');
  body.replaceChildren(...(matches.length ? matches.map(item => tableRow([
    formatter.format(new Date(item.created ?? item.created_at)), item.resource, item.resource_id,
    item.from_status || '—', item.to_status, item.actor || '—'
  ])) : [tableRow(['Nenhuma alteração encontrada', '', '', '', '', ''])]));
  auditStatus.textContent = matches.length ? `${matches.length} de ${auditEvents.length} alterações` : 'Nenhuma alteração encontrada.';
}

async function loadAudit() {
  if (!auditFilters) return;
  auditStatus.textContent = 'Carregando auditoria…';
  try {
    const response = await fetch('/api/admin/commercial-audit', { cache: 'no-store' });
    if (!response.ok) throw new Error('Auditoria indisponível.');
    auditEvents = await response.json();
    const select = auditFilters.elements.resource;
    const resources = [...new Set(auditEvents.map(item => item.resource).filter(Boolean))].sort();
    select.replaceChildren(new Option('Todos', ''), ...resources.map(value => new Option(value, value)));
    renderAudit();
  } catch (error) {
    auditEvents = [];
    byId('audit-events').replaceChildren();
    auditStatus.textContent = error.message;
  }
}

function tableRow(values) {
  const row = document.createElement('tr');
  for (const value of values) row.insertCell().textContent = value;
  return row;
}

function rowValue(row, field) {
  if (field === 'created') return row.created ?? row.created_at;
  if (field === 'updated') return row.updated ?? row.updated_at;
  return row[field];
}

function renderModuleSummary(panel, view, rows) {
  const moneyTotal = rows.reduce((sum, row) => sum + (Number(row.amount_cents) || 0), 0);
  const summary = panel.querySelector('.table-summary');
  if (summary) {
    const count = summary.querySelector('strong');
    const total = summary.querySelector('b');
    if (count) count.textContent = `${rows.length} registro${rows.length === 1 ? '' : 's'}`;
    if (total) total.textContent = money(moneyTotal);
  }
  const overview = panel.querySelector('.sales-overview-card');
  if (overview) {
    const total = overview.querySelector('div:first-child strong');
    if (total) total.textContent = money(moneyTotal);
    const counts = new Map(rows.map(row => [row.status, (rows.filter(item => item.status === row.status)).length]));
    const statusValues = [...overview.querySelectorAll('.status-grid span strong')];
    if (statusValues[0]) statusValues[0].textContent = `${counts.get('pending') ?? 0} • ${money(rows.filter(row => row.status === 'pending').reduce((sum, row) => sum + (Number(row.amount_cents) || 0), 0))}`;
    if (statusValues[1]) statusValues[1].textContent = `${counts.get('expired') ?? 0} • ${money(rows.filter(row => row.status === 'expired').reduce((sum, row) => sum + (Number(row.amount_cents) || 0), 0))}`;
    if (statusValues[2]) statusValues[2].textContent = `${counts.get('cancelled') ?? 0} • ${money(rows.filter(row => row.status === 'cancelled').reduce((sum, row) => sum + (Number(row.amount_cents) || 0), 0))}`;
  }
  const statusSelect = panel.querySelector('.module-status-filter');
  if (statusSelect && !statusSelect.dataset.ready) {
    const statuses = [...new Set(rows.map(row => row.status).filter(Boolean))];
    statusSelect.replaceChildren(new Option('Todos os status', ''));
    for (const value of statuses) statusSelect.append(new Option(value, value));
    statusSelect.dataset.ready = 'true';
  }
  const countLabel = panel.querySelector('.module-count');
  if (countLabel) countLabel.textContent = `${rows.length} registro${rows.length === 1 ? '' : 's'} persistido${rows.length === 1 ? '' : 's'}.`;
  return moneyTotal;
}

function renderCommercialViews() {
  // Eventos financeiros ficam em Vendas; cada módulo comercial usa seus
  // próprios registros persistidos e não dados derivados de eventos.
  updateDashboard();
}

async function loadCommercialModules() {
  await Promise.all(Object.entries(moduleViews).map(async ([view, [resource, fields]]) => {
    const panel = document.querySelector(`[data-view-panel="${view}"]`);
    const body = panel?.querySelector('tbody');
    if (!body) return;
    try {
      const response = await fetch('/api/admin/' + resource, {cache:'no-store'});
      if (!response.ok) return;
      const rows = await response.json();
      const query = panel.querySelector('input')?.value.trim().toLowerCase() ?? '';
      const selectedStatus = panel.querySelector('.module-status-filter')?.value ?? '';
      const filtered = rows.filter(row => (!query || Object.values(row).some(value => String(value ?? '').toLowerCase().includes(query))) && (!selectedStatus || row.status === selectedStatus));
      renderModuleSummary(panel, view, filtered);
      body.replaceChildren(...(filtered.length ? filtered.map(row => { const rendered = tableRow(fields.map(field => {
        const value = rowValue(row, field);
        if (field === 'amount_cents') return value ? money(value) : 'R$ 0,00';
        if (field === 'commission_bps') return `${(Number(value) / 100).toFixed(2)}%`;
        if (field === 'billing_type') return value === 'subscription' ? 'Assinatura' : 'Valor único';
        if (field === 'type') return ({mentoria:'Mentoria',curso_online:'Curso Online',evento:'Evento',produto_fisico:'Produto Físico',arquivo:'Arquivo',outros:'Outros'})[value] ?? value;
        if (field === 'price_cents') return money(Number(value || 0));
        if (['created','updated'].includes(field) && value) return formatter.format(new Date(value));
        return value || '—';
      }));
      if (view === 'affiliates' || view === 'contracts') {
        const statusCell = rendered.cells[rendered.cells.length - 1];
        const select = document.createElement('select');
        const values = view === 'affiliates' ? ['active', 'paused'] : ['pending', 'active', 'expired', 'cancelled'];
        for (const value of values) select.append(new Option(value, value, false, value === row.status));
        select.addEventListener('change', async () => {
          select.disabled = true;
          try {
            const response = await fetch(`/api/admin/${view}/${encodeURIComponent(row.id)}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({status:select.value}) });
            if (!response.ok) await loadCommercialModules();
          } finally { select.disabled = false; }
        });
        statusCell.replaceChildren(select);
      }
      if (view === 'leads') {
        const cell = rendered.insertCell();
        const select = document.createElement('select');
        for (const value of ['new','contacted','qualified','won','lost']) { const option = document.createElement('option'); option.value = value; option.textContent = ({new:'Novo',contacted:'Contatado',qualified:'Qualificado',won:'Ganho',lost:'Perdido'})[value]; option.selected = value === row.status; select.append(option); }
        select.addEventListener('change', async () => { select.disabled = true; const response = await fetch(`/api/admin/leads/${encodeURIComponent(row.id)}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({status:select.value}) }); if (!response.ok) await loadCommercialModules(); select.disabled = false; });
        cell.append(select);
      }
      if (view === 'subscriptions' || view === 'refunds') {
        const cell = rendered.insertCell();
        const action = document.createElement('button'); action.type = 'button'; action.className = 'text-button';
        const operation = view === 'subscriptions' ? (row.status === 'active' ? 'cancel' : 'activate') : (row.status === 'requested' ? 'approve' : row.status === 'approved' ? 'process' : 'cancel');
        action.textContent = view === 'subscriptions' ? (operation === 'cancel' ? 'Cancelar' : 'Ativar') : operation === 'approve' ? 'Aprovar' : operation === 'process' ? 'Processar' : 'Cancelar';
        action.addEventListener('click', async () => { action.disabled = true; const response = await fetch(`/api/admin/${view}/${encodeURIComponent(row.id)}/${operation}`, { method:'POST' }); if (response.ok) await loadCommercialModules(); else action.disabled = false; });
        cell.append(action);
        if (view === 'subscriptions' && ['active','past_due'].includes(row.status)) {
          const charge = document.createElement('button'); charge.type = 'button'; charge.className = 'text-button'; charge.textContent = 'Gerar cobrança';
          charge.addEventListener('click', async () => { charge.disabled = true; const response = await fetch(`/api/admin/subscriptions/${encodeURIComponent(row.id)}/charge`, { method:'POST' }); const body = await response.json().catch(() => ({})); if (response.ok && body.link) window.open(body.link, '_blank', 'noopener'); else if (!response.ok) charge.disabled = false; });
          cell.append(charge);
        }
      }
      if (view === 'products') {
        const cell = rendered.insertCell();
        const checkout = document.createElement('button'); checkout.type = 'button'; checkout.className = 'text-button'; checkout.textContent = 'Gerar checkout';
        checkout.addEventListener('click', async () => {
          const email = window.prompt('E-mail do comprador');
          if (!email) return;
          if (!Number.isSafeInteger(Number(row.price_cents)) || Number(row.price_cents) < 100) { window.alert('Defina um preço de pelo menos R$ 1,00 antes de gerar o checkout.'); return; }
          checkout.disabled = true;
          try { const response = await fetch('/api/admin/payments/create', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:row.title,centavos:Number(row.price_cents),email,reference:`product:${row.id}`}) }); const payload = await response.json().catch(() => ({})); if (!response.ok || !payload.link) throw Error(payload.error || 'Checkout indisponível.'); window.open(payload.link, '_blank', 'noopener'); } catch (error) { window.alert(error.message); } finally { checkout.disabled = false; }
        });
        cell.append(checkout);
      }
      return rendered; }) : [tableRow(Array(fields.length).fill('Nenhum registro encontrado'))]));
      panel.querySelector('.sales-integration-status')?.replaceWith(Object.assign(document.createElement('p'), {className:'sales-integration-status module-count', textContent:`${filtered.length} registro(s) persistido(s).`}));
    } catch { /* a view without a configured backend remains empty */ }
  }));
  await loadCommissions();
  await loadCommercialReport();
}

async function loadCommissions() {
  const panel = document.querySelector('[data-view-panel="affiliates"]');
  if (!panel) return;
  panel.querySelector('.commission-card')?.remove();
  try {
    const response = await fetch('/api/admin/commissions', { cache: 'no-store' });
    if (!response.ok) return;
    const rows = await response.json();
    const card = document.createElement('article');
    card.className = 'table-card commission-card';
    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th>Afiliado</th><th>Venda</th><th>Base</th><th>Comissão</th><th>Status</th><th>Ação</th></tr></thead>';
    const body = document.createElement('tbody');
    const data = rows.length ? rows : [{ affiliate_name: 'Nenhuma comissão calculada', payment_reference: '—', amount_cents: 0, commission_cents: 0, status: '—' }];
    for (const item of data) {
      const row = tableRow([item.affiliate_name, item.payment_reference, money(item.amount_cents), money(item.commission_cents), item.status]);
      const actionCell = row.insertCell();
      if (item.id) {
        const operation = item.status === 'pending' ? 'approve' : item.status === 'approved' ? 'pay' : null;
        if (operation) {
          const action = document.createElement('button'); action.type = 'button'; action.className = 'text-button'; action.textContent = operation === 'approve' ? 'Aprovar' : 'Marcar paga';
          action.addEventListener('click', async () => { action.disabled = true; const response = await fetch(`/api/admin/commissions/${encodeURIComponent(item.id)}/${operation}`, { method:'POST' }); if (response.ok) await loadCommissions(); else action.disabled = false; });
          const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'text-button'; cancel.textContent = 'Cancelar';
          cancel.addEventListener('click', async () => { cancel.disabled = true; const response = await fetch(`/api/admin/commissions/${encodeURIComponent(item.id)}/cancel`, { method:'POST' }); if (response.ok) await loadCommissions(); else cancel.disabled = false; });
          actionCell.append(action, cancel);
        } else actionCell.textContent = '—';
      } else actionCell.textContent = '—';
      body.append(row);
    }
    table.append(body);
    card.innerHTML = '<h2>Comissões calculadas</h2><p class="sales-integration-status">Valores gerados somente para pagamentos aprovados com afiliado atribuído.</p>';
    card.append(table);
    panel.append(card);
  } catch { /* backend sem a migração comercial permanece sem este painel */ }
}

async function loadCommercialReport() {
  const panel = document.querySelector('[data-view-panel="dashboard"]');
  if (!panel || panel.querySelector('.commercial-report-card')) return;
  try {
    const response = await fetch('/api/admin/commercial-report', { cache:'no-store' }); if (!response.ok) return;
    const report = await response.json(); const card = document.createElement('article'); card.className='sales-card commercial-report-card';
    const moneyValue = value => money(Number(value || 0));
    card.innerHTML = `<h2>Resumo comercial persistido</h2><div class="sales-stats"><article><span>Vendas processadas</span><strong>${moneyValue(report.paid?.amount_cents)}</strong><small>${report.paid?.count ?? 0} evento(s)</small></article><article><span>Comissões pendentes</span><strong>${moneyValue(report.commissions?.amount_cents)}</strong><small>${report.commissions?.count ?? 0} registro(s)</small></article><article><span>Assinaturas ativas</span><strong>${report.subscriptions?.count ?? 0}</strong><small>${moneyValue(report.subscriptions?.amount_cents)} recorrentes</small></article><article><span>Eventos aguardando</span><strong>${report.pending_events ?? 0}</strong><small>Recebidos pelo provedor</small></article></div>`;
    panel.append(card);
  } catch { /* relatório indisponível sem backend comercial */ }
}

function setupCommercialForms(){
  const definitions={affiliates:[['name','Nome'],['email','E-mail'],['commission_bps','Comissão em centésimos de %']],leads:[['name','Nome'],['email','E-mail'],['phone','Telefone'],['product','Produto']],contracts:[['customer','Cliente'],['title','Produto ou contrato'],['amount_cents','Valor em centavos'],['starts_at','Início da vigência'],['ends_at','Fim da vigência']],subscriptions:[['customer','Cliente'],['title','Plano'],['amount_cents','Valor em centavos'],['interval','Periodicidade'],['next_charge','Próxima cobrança']],refunds:[['customer','Cliente'],['reference','Referência da compra'],['reason','Motivo'],['amount_cents','Valor em centavos']]};
  const dialog=document.createElement('dialog');dialog.id='commercial-dialog';dialog.innerHTML='<form method="dialog" id="commercial-form"><h2 id="commercial-form-title">Novo registro</h2><div id="commercial-form-fields"></div><p id="commercial-form-status" role="status"></p><button type="button" id="commercial-close">Fechar</button><button class="primary-button" type="submit">Salvar</button></form>';document.body.append(dialog);
  let resource='';
  for(const [key,fields] of Object.entries(definitions)){const panel=document.querySelector(`[data-view-panel="${key}"]`);const heading=panel?.querySelector('.table-card');if(!heading)continue;const button=document.createElement('button');button.className='primary-button';button.type='button';button.textContent='+ Novo registro';heading.prepend(button);button.addEventListener('click',()=>{resource=key;byId('commercial-form-title').textContent='Novo '+({affiliates:'afiliado',leads:'lead',contracts:'contrato',subscriptions:'assinatura',refunds:'reembolso'})[key];const fieldsRoot=byId('commercial-form-fields');fieldsRoot.replaceChildren(...fields.map(([name,label])=>{const wrapper=document.createElement('label');wrapper.textContent=label;const input=document.createElement('input');input.name=name;input.required=!['phone','product','interval','amount_cents','starts_at','ends_at','next_charge'].includes(name);input.type=name==='email'?'email':name==='amount_cents'||name==='commission_bps'?'number':['starts_at','ends_at','next_charge'].includes(name)?'date':'text';input.min='0';input.step='1';wrapper.append(input);return wrapper}));byId('commercial-form-status').textContent='';dialog.showModal()})}
  byId('commercial-close').onclick=()=>dialog.close();dialog.addEventListener('cancel',()=>dialog.close());byId('commercial-form').addEventListener('submit',async event=>{event.preventDefault();const data=Object.fromEntries(new FormData(event.target));for(const key of ['amount_cents','commission_bps'])if(data[key]!==undefined&&data[key]!=='')data[key]=Number(data[key]);try{const response=await fetch('/api/admin/'+resource,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const body=await response.json();if(!response.ok)throw Error(body.error||'Não foi possível salvar.');dialog.close();await loadCommercialModules()}catch(error){byId('commercial-form-status').textContent=error.message}});
}

function setupProductForm() {
  const button = byId('new-product');
  if (!button) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'product-dialog';
  dialog.innerHTML = `<form method="dialog" id="product-form"><h2>Novo produto</h2><p class="helper">Escolha o tipo e configure a oferta comercial.</p><label>Tipo do produto<select name="type" required><option value="mentoria">Mentoria</option><option value="curso_online">Curso Online</option><option value="evento">Evento</option><option value="produto_fisico">Produto Físico</option><option value="arquivo">Arquivo</option><option value="outros">Outros</option></select></label><div id="product-type-help" class="product-type-help"></div><label>Título do produto<input name="title" required maxlength="180" placeholder="Título curto do produto"></label><label>Página de vendas<input name="sales_url" type="url" maxlength="2048" placeholder="https://.../produto"></label><label>Descrição<textarea name="description" required maxlength="20000" placeholder="Descreva o produto e seus benefícios"></textarea></label><div class="product-form-grid"><label>Categoria<input name="category" maxlength="120" placeholder="Ex.: Desenvolvimento"></label><label>Garantia (dias)<input name="guarantee_days" type="number" min="0" max="3650" value="7"></label><label>Tipo de cobrança<select name="billing_type"><option value="one_time">Valor único</option><option value="subscription">Assinatura</option></select></label><label>Moeda<select name="currency"><option value="BRL">R$ • Real</option><option value="USD">US$ • Dólar</option></select></label><label>Preço<input name="price" type="number" min="0" step="0.01" value="0" placeholder="0,00"></label></div><fieldset><legend>Métodos de pagamento</legend><label class="check-option"><input type="checkbox" name="payment_methods" value="credit_card" checked> Cartão de crédito</label><label class="check-option"><input type="checkbox" name="payment_methods" value="pix" checked> Pix</label><label class="check-option"><input type="checkbox" name="payment_methods" value="boleto"> Boleto</label><label class="check-option"><input type="checkbox" name="payment_methods" value="paypal"> PayPal</label></fieldset><label class="check-option"><input type="checkbox" name="terms_enabled"> Habilitar termos de uso</label><label>Termos de uso<textarea name="terms_text" maxlength="20000" placeholder="Opcional"></textarea></label><div id="product-details"></div><p id="product-form-status" role="status"></p><div class="dialog-actions"><button type="button" id="product-close">Cancelar</button><button class="primary-button" type="submit">Criar produto</button></div></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const details = dialog.querySelector('#product-details');
  const help = dialog.querySelector('#product-type-help');
  const labels = {mentoria:'Configure frequência e duração da mentoria.',curso_online:'Vincule o produto a um curso depois da criação.',evento:'Informe data, formato e local do evento.',produto_fisico:'Informe estoque e dados de entrega.',arquivo:'Informe o arquivo que será liberado após a compra.',outros:'Use os detalhes adicionais para descrever a oferta.'};
  const fields = {mentoria:[['frequency','Frequência','Ex.: 3 vezes por mês'],['duration','Duração','Ex.: 6 meses']],evento:[['event_date','Data do evento',''],['event_format','Formato','Online ou presencial'],['event_location','Local ou link','']],produto_fisico:[['sku','SKU',''],['stock','Estoque inicial','']],arquivo:[['file_url','URL do arquivo','https://...']]};
  const renderDetails = () => { const type=form.type.value; help.textContent=labels[type]; details.replaceChildren(); for(const [name,label,placeholder] of (fields[type]??[])){const wrapper=document.createElement('label');wrapper.textContent=label;const input=document.createElement('input');input.name='detail_'+name;input.placeholder=placeholder;input.type=name==='event_date'?'datetime-local':name==='stock'?'number':'text';if(name==='stock')input.min='0';wrapper.append(input);details.append(wrapper)} };
  form.type.addEventListener('change', renderDetails); renderDetails();
  button.addEventListener('click', () => { form.reset(); renderDetails(); dialog.showModal(); });
  dialog.querySelector('#product-close').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async event => { event.preventDefault(); const data=new FormData(form); const detailsData={}; for(const [key,value] of data.entries()) if(key.startsWith('detail_')) detailsData[key.slice(7)]=value; const price=Number(String(data.get('price')||'0').replace(',','.')); const payload={type:data.get('type'),title:data.get('title'),sales_url:data.get('sales_url'),description:data.get('description'),category:data.get('category'),guarantee_days:Number(data.get('guarantee_days')||7),billing_type:data.get('billing_type'),price_cents:Number.isFinite(price)&&price>=0?Math.round(price*100):0,currency:data.get('currency'),terms_enabled:data.get('terms_enabled')==='on',terms_text:data.get('terms_text'),payment_methods:data.getAll('payment_methods'),details:detailsData,status:'draft'}; const status=dialog.querySelector('#product-form-status'); try { const response=await fetch('/api/admin/products',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}); const body=await response.json().catch(()=>({})); if(!response.ok)throw Error(body.error||'Não foi possível criar o produto.'); status.textContent='Produto criado com sucesso.'; await loadCommercialModules(); setTimeout(()=>dialog.close(),400); } catch(error){ status.textContent=error.message; } });
}

function money(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

function updateDashboard() {
  if (!events) return;
  const paid = events.filter(event => event.status === 'processed' && ['payment', 'payment.approved'].includes(event.type));
  const now = Date.now();
  const today = paid.filter(event => now - new Date(event.created_at).getTime() >= 0 && now - new Date(event.created_at).getTime() < 86400000);
  const month = paid.filter(event => now - new Date(event.created_at).getTime() >= 0 && now - new Date(event.created_at).getTime() < 30 * 86400000);
  const totals = [
    [today, document.querySelector('.sales-stats article:nth-child(1) strong')],
    [month, document.querySelector('.sales-stats article:nth-child(2) strong')],
    [paid, document.querySelector('.sales-stats article:nth-child(3) strong')]
  ];
  for (const [items, element] of totals) {
    if (element) element.textContent = money(items.reduce((sum, item) => sum + item.amount_cents, 0));
  }
  const wallet = document.querySelector('.sales-stats .wallet strong');
  if (wallet) wallet.textContent = money(paid.reduce((sum, item) => sum + item.amount_cents, 0));

  const chart = document.querySelector('.sales-chart');
  if (chart) {
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (6 - index));
      return date;
    });
    const amounts = days.map(day => paid.filter(event => {
      const created = new Date(event.created_at);
      return created >= day && created < new Date(day.getTime() + 86400000);
    }).reduce((sum, item) => sum + item.amount_cents, 0));
    const maximum = Math.max(...amounts, 1);
    chart.replaceChildren(...amounts.map((amount, index) => {
      const bar = document.createElement('div');
      bar.className = 'sales-chart-bar';
      bar.style.height = `${Math.max(8, amount / maximum * 100)}%`;
      bar.title = `${days[index].toLocaleDateString('pt-BR')} • ${money(amount)}`;
      return bar;
    }));
  }

  const recent = document.querySelector('.sales-columns .sales-empty');
  if (recent) {
    const items = paid.slice(0, 5);
    recent.replaceChildren(...(items.length ? items.map(item => {
      const line = document.createElement('div');
      line.className = 'recent-sale';
      line.textContent = `${item.title || item.reference} • ${item.amount_cents > 0 ? money(item.amount_cents) : 'Valor indisponível'}`;
      return line;
    }) : ['Nenhuma venda processada encontrada.']));
  }

  const productList = document.querySelector('.product-empty .sales-empty');
  if (productList) {
    const products = [...paid.reduce((map, item) => {
      const title = item.title || item.reference || 'Produto sem título';
      const current = map.get(title) || { title, amount: 0, count: 0 };
      current.amount += Number(item.amount_cents) || 0;
      current.count += 1;
      map.set(title, current);
      return map;
    }, new Map()).values()].sort((a, b) => b.amount - a.amount).slice(0, 5);
    productList.replaceChildren(...(products.length ? products.map(item => {
      const line = document.createElement('div');
      line.className = 'recent-sale';
      line.textContent = `${item.title} • ${money(item.amount)} • ${item.count} venda${item.count === 1 ? '' : 's'}`;
      return line;
    }) : ['Nenhum produto vendido ainda.']));
  }
}

function markDashboardUnavailable() {
  document.querySelectorAll('.sales-stats strong').forEach(element => { element.textContent = 'Indisponível'; });
  document.querySelectorAll('.sales-stats small').forEach(element => { element.textContent = 'Não foi possível consultar os eventos'; });
  const chart = document.querySelector('.sales-chart');
  if (chart) chart.replaceChildren('Histórico financeiro indisponível.');
  const recent = document.querySelector('.sales-columns .sales-empty');
  if (recent) recent.textContent = 'Histórico financeiro indisponível.';
  const products = document.querySelector('.product-empty .sales-empty');
  if (products) products.textContent = 'Ranking indisponível sem histórico financeiro.';
}

async function loadEvents() {
  refresh.disabled = true;
  status.textContent = 'Carregando histórico…';
  try {
    const response = await fetch('/api/admin/payments/history', { cache: 'no-store' });
    if (response.status === 401) {
      const login = document.createElement('a');
      login.href = '/auth/login';
      login.textContent = 'Entrar para consultar pagamentos';
      status.replaceChildren(login);
      newCharge.disabled = true;
      events = null;
      byId('payment-events').replaceChildren();
      return;
    }
    if (!response.ok) throw new Error('Histórico indisponível');
    events = await response.json();
    renderEvents();
    await loadCommercialModules();
    newCharge.disabled = false;
  } catch {
    status.textContent = 'Não foi possível atualizar o histórico.';
    markDashboardUnavailable();
  } finally {
    refresh.disabled = false;
  }
}

window.addEventListener('hashchange', activate);
auditFilters?.addEventListener('input', renderAudit);
auditFilters?.addEventListener('submit', event => event.preventDefault());
byId('refresh-audit')?.addEventListener('click', loadAudit);
byId('export-audit')?.addEventListener('click', () => {
  const rows = [...byId('audit-events').querySelectorAll('tr')].map(row => [...row.cells].map(cell => cell.textContent.trim()));
  const csv = rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(';')).join('\n');
  const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' })); link.download = 'avila-auditoria.csv'; link.click(); URL.revokeObjectURL(link.href);
});
setupCommercialForms();
filters.addEventListener('input', renderEvents);
filters.addEventListener('submit', event => event.preventDefault());
refresh.addEventListener('click', loadEvents);
processButton.addEventListener('click', async () => {
  processButton.disabled = true;
  try {
    const response = await fetch('/api/admin/payments/process', { method: 'POST' });
    if (!response.ok) throw new Error('Processamento indisponível');
    await loadEvents();
  } catch {
    status.textContent = 'Não foi possível processar os eventos recebidos.';
  } finally {
    processButton.disabled = false;
  }
});
newCharge.addEventListener('click', () => dialog.showModal());
byId('close-charge').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => {
  if (form.querySelector('[type=submit]').disabled) event.preventDefault();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  const result = byId('charge-result');
  const submit = form.querySelector('[type=submit]');
  const close = byId('close-charge');
  if (submit.disabled) return;
  const data = new FormData(form);
  const centavos = Math.round(Number(data.get('amount')) * 100);
  if (!Number.isSafeInteger(centavos) || centavos < 100 || !data.get('title').trim()) {
    result.textContent = 'Preencha o título e um valor válido a partir de R$ 1,00.';
    return;
  }
  submit.disabled = close.disabled = true;
  result.textContent = 'Enviando cobrança…';
  try {
    const response = await fetch('/api/admin/payments/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: data.get('title'), centavos, email: data.get('email'), reference: data.get('reference') })
    });
    if (response.status === 401) {
      result.textContent = 'Sua sessão expirou. Entre novamente e reabra Vendas.';
      return;
    }
    if (!response.ok) throw new Error('Cobrança indisponível');
    const payload = await response.json();
    const checkout = URL.parse(payload.link ?? '');
    if (checkout?.protocol === 'https:') {
      const anchor = document.createElement('a');
      anchor.href = checkout.href;
      anchor.textContent = 'Abrir checkout';
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      result.replaceChildren('Cobrança enviada • ', anchor);
    } else {
      result.textContent = 'Solicitação aceita. O serviço de cobrança não retornou um link de checkout.';
    }
    form.reset();
  } catch {
    result.textContent = 'O envio ficou sem confirmação. Confira a cobrança antes de tentar novamente.';
  } finally {
    submit.disabled = close.disabled = false;
  }
});

function setupBillingSettings() {
  const panel = document.querySelector('[data-view-panel="settings"]');
  if (!panel) return;
  panel.querySelectorAll('input,select,button').forEach(element => element.disabled = false);
  const labels = [...panel.querySelectorAll('label')];
  const fields = labels.map(label => label.querySelector('input'));
  const save = panel.querySelector('button.primary-button');
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  panel.querySelector('.sales-settings')?.append(feedback);
  fetch('/api/admin/billing-settings', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).then(data => {
    if (!data) return;
    if (fields[0]) fields[0].value = data.pix_minutes ?? data.pixMinutes ?? 60;
    if (fields[1]) fields[1].value = data.card_minutes ?? data.cardMinutes ?? 30;
    if (fields[2]) fields[2].value = data.boleto_days ?? data.boletoDays ?? 3;
    if (fields[3]) fields[3].value = data.support_phone ?? data.supportPhone ?? '';
  }).catch(() => {});
  save?.addEventListener('click', async event => {
    event.preventDefault(); save.disabled = true;
    try {
      const response = await fetch('/api/admin/billing-settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        pixMinutes: Number(fields[0]?.value), cardMinutes: Number(fields[1]?.value), boletoDays: Number(fields[2]?.value), supportPhone: fields[3]?.value ?? ''
      }) });
      if (!response.ok) throw new Error('Não foi possível salvar as configurações.');
      feedback.textContent = 'Configurações de cobrança salvas.';
    } catch (error) { feedback.textContent = error.message; } finally { save.disabled = false; }
  });
}

document.querySelectorAll('.sales-integration-status').forEach(element => { element.textContent = 'Dados exibidos a partir dos eventos financeiros persistidos.'; });
document.querySelectorAll('[data-view-panel] input, [data-view-panel] select').forEach(element => {
  if (element.closest('[data-view-panel="settings"]')) return;
  element.disabled = false;
  element.addEventListener('input', loadCommercialModules);
  element.addEventListener('change', loadCommercialModules);
});
document.querySelectorAll('[data-export-module]').forEach(button => {
  button.addEventListener('click', () => {
    const view = button.dataset.exportModule;
    const panel = document.querySelector(`[data-view-panel="${view}"]`);
    const headers = [...panel.querySelectorAll('thead th')].map(cell => cell.textContent.trim());
    const rows = [...panel.querySelectorAll('tbody tr')].map(row => [...row.cells].map(cell => cell.textContent.trim()));
    const csv = [headers, ...rows].map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(';')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `avila-${view}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
});
activate();
setupBillingSettings();
setupProductForm();
loadEvents();
loadCommercialModules();
loadAudit();
