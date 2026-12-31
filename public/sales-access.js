// Vendas: curso liberado por produto e pagamento de afiliados.
(() => {
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
  const call = async (url, options) => {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || 'Não foi possível concluir a operação.');
    return body;
  };
  const post = (url, data, method = 'POST') => call(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const money = cents => (Number(cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const card = (view, title) => {
    const node = el('article', undefined, 'table-card');
    const list = el('div');
    node.append(el('h2', title), list);
    document.querySelector(`[data-view-panel="${view}"]`)?.append(node);
    return list;
  };
  const products = card('products', 'Curso liberado por produto');
  const payouts = card('affiliates', 'Pagamento de afiliados');

  async function loadProducts() {
    try {
      const [rows, courses] = await Promise.all([call('/api/admin/products'), call('/api/courses')]);
      products.replaceChildren(...(rows.length ? rows.map(product => {
        const form = el('form', undefined, 'filter-bar');
        const course = el('select');
        course.setAttribute('aria-label', `Curso de ${product.title}`);
        course.append(new Option('Não libera curso', ''), ...courses.map(item => new Option(item.title, item.id)));
        course.value = product.course_id ?? '';
        const rate = el('input');
        rate.type = 'number'; rate.min = '0'; rate.max = '100'; rate.step = '0.01';
        rate.placeholder = 'Comissão % (padrão do afiliado)';
        rate.setAttribute('aria-label', `Comissão de ${product.title}`);
        rate.value = product.affiliate_commission_bps == null ? '' : product.affiliate_commission_bps / 100;
        const status = el('small');
        form.append(el('strong', product.title), course, rate, el('button', 'Salvar'), status);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          try {
            await post(`/api/admin/products/${product.id}`, { course_id: course.value, affiliate_commission_bps: rate.value === '' ? '' : Math.round(Number(rate.value) * 100) }, 'PATCH');
            status.textContent = 'Salvo.';
          } catch (error) { status.textContent = error.message; }
        });
        return form;
      }) : [el('small', 'Nenhum produto cadastrado.')]));
    } catch (error) { products.replaceChildren(el('small', error.message)); }
  }

  async function loadPayouts() {
    try {
      const [commissions, history] = await Promise.all([call('/api/admin/commissions'), call('/api/admin/payouts')]);
      const due = new Map();
      for (const row of commissions.filter(item => item.status === 'approved')) {
        const total = due.get(row.affiliate_id) ?? { name: row.affiliate_name, cents: 0 };
        total.cents += Number(row.commission_cents);
        due.set(row.affiliate_id, total);
      }
      const forms = [...due].map(([id, total]) => {
        const form = el('form', undefined, 'filter-bar');
        const reference = el('input');
        reference.required = true; reference.maxLength = 255; reference.placeholder = 'Comprovante do Pix';
        const status = el('small');
        form.append(el('strong', `${total.name}: ${money(total.cents)}`), reference, el('button', 'Registrar como pago'), status);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          try { await post(`/api/admin/affiliates/${id}/payout`, { reference: reference.value }); await loadPayouts(); }
          catch (error) { status.textContent = error.message; }
        });
        return form;
      });
      payouts.replaceChildren(el('p', 'O sistema só registra o pagamento; a transferência é feita por você.'),
        ...(forms.length ? forms : [el('small', 'Nenhuma comissão aprovada a pagar.')]),
        ...history.map(item => el('div', `${new Date(item.created_at).toLocaleDateString('pt-BR')} · ${item.affiliate_name} · ${money(item.amount_cents)} · ${item.reference}`)));
    } catch (error) { payouts.replaceChildren(el('small', error.message)); }
  }
  window.addEventListener('hashchange', () => { loadProducts(); loadPayouts(); });
  loadProducts();
  loadPayouts();
})();
