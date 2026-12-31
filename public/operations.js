// Painel: pendências operacionais e diagnóstico de domínios.
(() => {
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
  const call = async (url, options) => {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || 'Não foi possível concluir a operação.');
    return body;
  };
  const overview = document.querySelector('[data-panel="overview"]');
  const card = el('article', undefined, 'panel-card');
  card.id = 'alerts-card';
  const list = el('div');
  const refresh = el('button', 'Atualizar', 'text-button');
  refresh.type = 'button';
  card.append(el('h3', 'Pendências'), refresh, list);
  overview?.append(card);

  async function loadAlerts() {
    try {
      const alerts = await call('/api/admin/alerts');
      list.replaceChildren(...(alerts.length ? alerts.map(alert => {
        const row = el('div', undefined, 'usage-row');
        row.append(el('strong', alert.title), el('small', alert.detail || ''));
        if (alert.retry) {
          const button = el('button', 'Tentar de novo', 'text-button');
          button.type = 'button';
          button.addEventListener('click', async () => {
            button.disabled = true;
            try {
              await call(alert.retry, { method: 'POST' });
              if (alert.kind === 'payment') await call('/api/admin/payments/process', { method: 'POST' });
              await loadAlerts();
            } catch (error) { button.textContent = error.message; }
          });
          row.append(button);
        }
        return row;
      }) : [el('small', 'Nada pendente.')]));
    } catch (error) { list.replaceChildren(el('small', error.message)); }
  }
  refresh.addEventListener('click', loadAlerts);
  loadAlerts();

  // A lista de domínios é redesenhada pelo admin.js; o botão é recolocado a cada vez.
  const domains = document.querySelector('#domains-list');
  if (!domains) return;
  const decorate = () => domains.querySelectorAll('[data-verify-domain]').forEach(verify => {
    if (verify.parentElement.querySelector('[data-diagnose]')) return;
    const button = el('button', 'Diagnosticar', 'text-button');
    button.type = 'button';
    button.dataset.diagnose = verify.dataset.verifyDomain;
    button.addEventListener('click', async () => {
      const row = button.closest('.usage-row');
      let output = row.querySelector('.diagnostics');
      if (!output) { output = el('small', undefined, 'diagnostics'); row.append(output); }
      output.textContent = 'Consultando DNS e certificado…';
      try {
        const report = await call(`/api/admin/domains/${button.dataset.diagnose}/diagnostics`);
        const names = { ownership: 'Posse (TXT)', dns: 'DNS', https: 'Certificado', verified: 'Verificação' };
        output.replaceChildren(...Object.entries(report.checks).map(([key, check]) => el('div', `${check.ok ? '✓' : '✗'} ${names[key]}: ${check.detail}`)));
        if (report.provider) output.append(el('div', `${report.provider.name}: ${report.provider.status}`));
      } catch (error) { output.textContent = error.message; }
    });
    verify.after(button);
  });
  new MutationObserver(decorate).observe(domains, { childList: true, subtree: true });
  decorate();
})();
