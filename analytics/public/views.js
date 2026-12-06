import { h, format, personName, initials } from './ui.js';
import { areaChart, sparkBars, funnelChart } from './charts.js';
import { FILTER_LABELS } from './app.js';

const METRICS = [
  { key: 'visitors', label: 'Visitantes únicos', value: format.number, axis: format.number, help: 'Perfis distintos com sessão iniciada no período' },
  { key: 'sessions', label: 'Sessões', value: format.number, axis: format.number, help: 'Visitas encerradas após 30 minutos sem atividade' },
  { key: 'pageviews', label: 'Visualizações', value: format.number, axis: format.number, help: 'Eventos page_view' },
  { key: 'pagesPerSession', label: 'Páginas por sessão', value: format.decimal, axis: format.decimal, help: 'Visualizações divididas por sessões' },
  { key: 'bounceRate', label: 'Taxa de rejeição', value: format.percent, axis: v => format.number(v) + '%', better: 'down', help: 'Sessões com no máximo uma página vista' },
  { key: 'duration', label: 'Duração média', value: format.duration, axis: format.duration, help: 'Do primeiro ao último evento da sessão' }
];
const TYPE_LABELS = { busca: 'Busca', social: 'Social', direto: 'Direto', 'referência': 'Referência', campanha: 'Campanha', ia: 'Assistentes de IA', email: 'E-mail' };

function pageHead(title, ...extra) {
  return h('div', { class: 'page-title' }, h('h1', {}, title), extra.length ? h('div', { class: 'filters', style: { margin: 0 } }, extra) : null);
}

function delta(current, previous, better = 'up') {
  if (!previous) return h('span', { class: 'delta flat', title: 'Sem dados no período anterior' }, '—');
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.05) return h('span', { class: 'delta flat' }, '0,0%');
  const up = change > 0;
  const good = better === 'up' ? up : !up;
  return h('span', { class: 'delta ' + (good ? 'good' : 'bad'), title: 'Comparado ao período anterior' },
    h('span', { 'aria-hidden': 'true' }, up ? '▲ ' : '▼ '), h('span', { class: 'sr-only' }, up ? 'alta de ' : 'queda de '), format.percent(Math.abs(change)));
}

function labels(interval) {
  return interval === 'hour'
    ? { tick: format.time, point: ts => format.dateTime(ts) }
    : { tick: format.day, point: ts => format.longDay(ts) };
}

function person(ctx, row, id = row.profile_id ?? row.id) {
  return h('a', { class: 'person', href: ctx.link('profile', id, new URLSearchParams()) },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(row)),
    h('span', {}, h('strong', {}, personName({ ...row, profile_id: id })), row.email ? h('small', {}, row.email) : row.identified ? null : h('small', {}, id.slice(0, 12) + '…')));
}

function empty(text) { return h('div', { class: 'empty' }, text); }

function summarize(properties, limit = 3) {
  return Object.entries(properties ?? {}).slice(0, limit).map(([key, value]) => key + ': ' + value).join(' · ');
}

function propertyList(entries) {
  const list = h('dl', { class: 'props' });
  for (const [key, value] of entries) list.append(h('dt', {}, key), h('dd', {}, value === null || value === undefined || value === '' ? '—' : String(value)));
  return list;
}

// ---------------------------------------------------------------- visão geral

const BREAKDOWN_CARDS = [
  { title: 'Origens', tabs: [['referrer_name', 'Origem'], ['referrer_type', 'Tipo'], ['utm_source', 'Fonte UTM'], ['utm_campaign', 'Campanha']] },
  { title: 'Páginas', tabs: [['path', 'Mais vistas'], ['entry_path', 'Entrada'], ['exit_path', 'Saída']] },
  { title: 'Tecnologia', tabs: [['device', 'Dispositivo'], ['browser', 'Navegador'], ['os', 'Sistema']] }
];

function breakdownCard(ctx, params, spec, initial) {
  let selected = spec.tabs[0][0];
  let expanded = false;
  const body = h('div', {});
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const cache = new Map([[selected, initial]]);

  function table(data) {
    if (!data.rows.length) return empty('Sem dados no período.');
    const max = Math.max(...data.rows.map(row => row.primary_value), 1);
    const rows = expanded ? data.rows : data.rows.slice(0, 10);
    const filterable = data.dimension in FILTER_LABELS;
    const result = h('div', {}, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, spec.tabs.find(tab => tab[0] === data.dimension)[1]),
        h('th', { class: 'r' }, data.columns[0]), h('th', { class: 'r' }, data.columns[1]))),
      h('tbody', {}, rows.map(row => {
        const fallback = row.label.startsWith('(');
        const display = data.dimension === 'referrer_type' ? TYPE_LABELS[row.label] ?? row.label : row.label;
        const apply = () => ctx.update({ ['f.' + data.dimension]: row.label });
        return h('tr', { class: filterable && !fallback ? 'clickable' : '', onclick: filterable && !fallback ? apply : null,
          title: filterable && !fallback ? 'Filtrar por ' + display : null },
          h('td', { class: 'bar-cell' }, h('i', { class: 'fill', style: { width: (row.primary_value / max) * 100 + '%' } }),
            filterable && !fallback
              ? h('button', { class: 'link', type: 'button', style: { color: 'inherit', textDecoration: 'none', position: 'relative' }, onclick: event => { event.stopPropagation(); apply(); } }, display)
              : h('span', {}, display)),
          h('td', { class: 'r num' }, format.number(row.primary_value)),
          h('td', { class: 'r num muted' }, format.number(row.secondary_value)));
      }))));
    if (data.rows.length > 10) result.append(h('div', { class: 'pager' }, h('span', { class: 'muted' }, data.rows.length + ' itens'),
      h('button', { class: 'link', type: 'button', onclick: () => { expanded = !expanded; body.replaceChildren(table(data)); } }, expanded ? 'Mostrar menos' : 'Mostrar todos')));
    return result;
  }

  async function select(dimension) {
    selected = dimension;
    expanded = false;
    for (const tab of tabs.children) tab.setAttribute('aria-selected', String(tab.dataset.dimension === dimension));
    if (!cache.has(dimension)) {
      body.style.opacity = '.55';
      try { cache.set(dimension, await ctx.api('breakdown', new URLSearchParams([...params, ['dimension', dimension]]))); }
      catch (error) { body.replaceChildren(h('div', { class: 'error' }, error.message)); return; }
      finally { body.style.opacity = ''; }
    }
    if (selected === dimension) body.replaceChildren(table(cache.get(dimension)));
  }

  for (const [dimension, label] of spec.tabs) {
    tabs.append(h('button', { type: 'button', role: 'tab', dataset: { dimension }, 'aria-selected': String(dimension === selected), onclick: () => select(dimension) }, label));
  }
  body.replaceChildren(table(initial));
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, spec.title), tabs), body);
}

async function overview(ctx) {
  const params = ctx.rangeParams();
  const [data, stats, realtime, ...initial] = await Promise.all([
    ctx.api('overview', params), ctx.api('event-stats', params), ctx.api('realtime'),
    ...BREAKDOWN_CARDS.map(card => ctx.api('breakdown', new URLSearchParams([...params, ['dimension', card.tabs[0][0]]])))
  ]);
  const metric = METRICS.find(item => item.key === ctx.state.params.get('metric')) ?? METRICS[0];
  const { tick, point } = labels(data.range.interval);
  const tiles = h('div', { class: 'tiles' },
    METRICS.map(item => h('button', { type: 'button', class: 'tile', 'aria-pressed': String(item === metric), title: item.help,
      onclick: () => ctx.update({ metric: item.key }) },
      h('span', { class: 'label' }, h('span', {}, item.label), delta(data.current[item.key], data.previous[item.key], item.better)),
      h('span', { class: 'value num' }, item.value(data.current[item.key])),
      sparkBars(data.series.slice(-24).map(p => p[item.key]), { label: 'Tendência de ' + item.label }))),
    h('div', { class: 'tile static', title: 'Visitantes com eventos nos últimos 30 minutos' },
      h('span', { class: 'label' }, h('span', {}, 'Ao vivo · 30 min')),
      h('span', { class: 'value num' }, format.full(realtime.visitors)),
      sparkBars(realtime.counts, { label: 'Eventos por minuto nos últimos 30 minutos' })));
  const chart = areaChart({
    title: metric.label,
    points: data.series.map(p => ({ t: p.t, v: p[metric.key] })),
    previous: data.previousSeries.map(p => ({ t: p.t, v: p[metric.key] })),
    format: { axis: metric.axis, value: metric.value }, tickLabel: tick,
    // O balde que contém o momento atual ainda está incompleto.
    pointLabel: t => point(t) + (t + (data.range.interval === 'hour' ? 3_600_000 : 86_400_000) > Date.now() && t >= data.range.from ? ' · em andamento' : '')
  });
  const chartCard = h('section', { class: 'card', style: { marginTop: '16px' } },
    h('div', { class: 'card-head' }, h('h2', {}, metric.label),
      h('div', { class: 'legend' }, h('span', {}, h('i', { style: { background: 'var(--series)' } }), 'Período atual'),
        h('span', {}, h('i', { style: { background: 'var(--previous)' } }), 'Período anterior'))),
    h('div', { class: 'card-body' }, chart));
  const maxEvent = Math.max(...stats.rows.map(row => row.count), 1);
  const eventsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Eventos'), h('a', { class: 'link', href: ctx.link('events', null, new URLSearchParams([...ctx.rangeParams(), ['tab', 'stats']])) }, 'Ver todos')),
    stats.rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Evento'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'r' }, 'Perfis'))),
      h('tbody', {}, stats.rows.slice(0, 10).map(row => h('tr', { class: 'clickable', onclick: () => ctx.go('events', null, ctx.rangeParams({ event: row.name })) },
        h('td', { class: 'bar-cell' }, h('i', { class: 'fill', style: { width: (row.count / maxEvent) * 100 + '%' } }), h('span', {}, row.name)),
        h('td', { class: 'r num' }, format.number(row.count)), h('td', { class: 'r num muted' }, format.number(row.profiles)))))) : empty('Nenhum evento no período.'));
  return h('div', {}, tiles, chartCard,
    h('div', { class: 'grid-2' }, BREAKDOWN_CARDS.map((card, index) => breakdownCard(ctx, params, card, initial[index])), eventsCard));
}

// ---------------------------------------------------------------- eventos

const EVENT_PARAMS = ['event', 'prop', 'profile', 'session', 'path'];

function eventParams(ctx, extra = {}) {
  const params = ctx.rangeParams(extra);
  for (const key of EVENT_PARAMS) { const value = ctx.state.params.get(key); if (value && !params.has(key)) params.set(key, value); }
  return params;
}

function eventDetail(ctx, row) {
  const context = [['Horário', format.dateTime(row.created_at)], ['Página', row.path], ['Origem da sessão', row.referrer_name],
    ['Dispositivo', [row.device, row.browser, row.os].filter(Boolean).join(' · ')], ['Fonte', row.server ? 'servidor' : 'navegador']];
  return h('div', { class: 'detail' },
    h('div', {}, h('h3', { style: { margin: '0 0 8px', fontSize: '13px' } }, 'Propriedades'),
      Object.keys(row.properties).length ? propertyList(Object.entries(row.properties)) : h('p', { class: 'muted', style: { margin: 0 } }, 'Sem propriedades.')),
    h('div', {}, h('h3', { style: { margin: '0 0 8px', fontSize: '13px' } }, 'Contexto'), propertyList(context)),
    h('div', { class: 'actions' },
      h('a', { class: 'button', href: ctx.link('profile', row.profile_id, new URLSearchParams()) }, 'Jornada do perfil'),
      row.session_id ? h('a', { class: 'button', href: ctx.link('sessions', row.session_id, new URLSearchParams()) }, 'Abrir sessão') : null));
}

function eventRows(ctx, rows) {
  return rows.flatMap(row => {
    const detail = h('tr', { class: 'detail-row', hidden: true }, h('td', { colspan: 5 }, eventDetail(ctx, row)));
    const main = h('tr', { class: 'clickable', tabindex: 0, 'aria-expanded': 'false',
      onclick: event => { if (event.target.closest('a')) return; detail.hidden = !detail.hidden; main.setAttribute('aria-expanded', String(!detail.hidden)); },
      onkeydown: event => { if (event.key === 'Enter' && event.target === main) main.click(); } },
      h('td', { class: 'num muted', style: { whiteSpace: 'nowrap' } }, format.dateTime(row.created_at)),
      h('td', {}, h('span', { class: 'event-name' }, row.name), row.server ? [' ', h('span', { class: 'badge' }, 'servidor')] : null,
        row.name !== 'page_view' && Object.keys(row.properties).length ? h('div', { class: 'muted', style: { fontSize: '12px' } }, summarize(row.properties)) : null),
      h('td', { style: { overflowWrap: 'anywhere' } }, row.path ?? '—'),
      h('td', {}, person(ctx, row)),
      h('td', { class: 'muted' }, row.device ?? '—'));
    return [main, detail];
  });
}

async function events(ctx) {
  const tab = ctx.state.params.get('tab') === 'stats' ? 'stats' : 'stream';
  const names = await ctx.api('event-names');
  const current = name => ctx.state.params.get(name) ?? '';
  const eventSelect = h('select', { class: 'input', 'aria-label': 'Evento' }, h('option', { value: '' }, 'Todos os eventos'),
    names.map(item => h('option', { value: item.name, selected: item.name === current('event') }, item.name)));
  const propInput = h('input', { class: 'input', type: 'text', placeholder: 'propriedade=valor', value: current('prop'), 'aria-label': 'Filtro de propriedade', size: 22 });
  const form = h('form', { class: 'filters', onsubmit: event => { event.preventDefault(); ctx.update({ event: eventSelect.value, prop: propInput.value.trim() }); } },
    eventSelect, propInput, h('button', { class: 'button', type: 'submit' }, 'Aplicar'),
    ['profile', 'session', 'path'].filter(current).map(key => h('span', { class: 'chip' },
      h('span', {}, { profile: 'Perfil', session: 'Sessão', path: 'Página' }[key] + ': '), h('b', {}, current(key).slice(0, 18)),
      h('button', { type: 'button', 'aria-label': 'Remover filtro', onclick: () => ctx.update({ [key]: null }) }, '×'))));
  const tabs = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Modo' },
    h('button', { type: 'button', 'aria-pressed': String(tab === 'stream'), onclick: () => ctx.update({ tab: null }) }, 'Fluxo'),
    h('button', { type: 'button', 'aria-pressed': String(tab === 'stats'), onclick: () => ctx.update({ tab: 'stats' }) }, 'Estatísticas'));

  if (tab === 'stats') {
    const statsParams = eventParams(ctx);
    if (statsParams.get('range') === 'all') statsParams.set('range', '90d');
    const stats = await ctx.api('event-stats', statsParams);
    const table = stats.rows.length ? h('div', { class: 'table-scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Evento'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'r' }, 'Variação'), h('th', { class: 'r' }, 'Perfis únicos'), h('th', {}, 'Tendência'))),
      h('tbody', {}, stats.rows.map(row => h('tr', { class: 'clickable', onclick: () => ctx.go('events', null, eventParams(ctx, { event: row.name })) },
        h('td', {}, h('span', { class: 'event-name' }, row.name)),
        h('td', { class: 'r num' }, format.full(row.count)),
        h('td', { class: 'r' }, delta(row.count, row.previous)),
        h('td', { class: 'r num' }, format.full(row.profiles)),
        h('td', {}, sparkBars(row.series, { width: 160, label: 'Tendência de ' + row.name }))))))) : empty('Nenhum evento no período.');
    return h('div', {}, pageHead('Eventos', tabs), form, h('section', { class: 'card' }, table));
  }

  const params = eventParams(ctx);
  const page = await ctx.api('events', params);
  const tbody = h('tbody', {}, eventRows(ctx, page.rows));
  const more = h('button', { class: 'button', type: 'button', hidden: !page.next });
  more.textContent = 'Carregar mais';
  let next = page.next;
  more.addEventListener('click', async () => {
    more.disabled = true;
    try {
      const nextPage = await ctx.api('events', new URLSearchParams([...params, ['before', next]]));
      tbody.append(...eventRows(ctx, nextPage.rows));
      next = nextPage.next;
      more.hidden = !next;
    } finally { more.disabled = false; }
  });
  const table = page.rows.length ? h('div', { class: 'table-scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Quando'), h('th', {}, 'Evento'), h('th', {}, 'Página'), h('th', {}, 'Perfil'), h('th', {}, 'Dispositivo'))), tbody))
    : empty('Nenhum evento corresponde aos filtros.');
  return h('div', {}, pageHead('Eventos', tabs), form, h('section', { class: 'card' }, table, h('div', { class: 'pager', hidden: !page.next }, h('span', { class: 'muted' }, 'Mais recentes primeiro'), more)));
}

// ---------------------------------------------------------------- funis

const WINDOWS = [[1, '1 hora'], [6, '6 horas'], [24, '24 horas'], [72, '3 dias'], [168, '7 dias'], [720, '30 dias']];
const PRESET = ['page_view', 'course_viewed', 'signup_completed', 'checkout_started', 'purchase_completed'];

function stepLabel(step) {
  const where = (step.where ?? []).filter(item => item.key).map(item => item.key + ' = ' + item.value).join(', ');
  return step.event + (where ? ' (' + where + ')' : '');
}

async function funnels(ctx) {
  const names = (await ctx.api('event-names')).map(item => item.name);
  let steps;
  try { steps = JSON.parse(ctx.state.params.get('steps') ?? 'null'); } catch { steps = null; }
  if (!Array.isArray(steps) || steps.length < 2) {
    const preset = PRESET.filter(name => names.includes(name));
    steps = (preset.length >= 2 ? preset : names.slice(0, 2)).map(event => ({ event, where: [] }));
  }
  const draft = steps.map(step => ({ event: step.event, where: (step.where ?? []).map(item => ({ ...item })) }));
  const windowHours = Number(ctx.state.params.get('window') ?? 24);
  const group = ctx.state.params.get('group') === 'profile' ? 'profile' : 'session';
  const keysCache = new Map();
  const keys = async event => {
    if (!keysCache.has(event)) keysCache.set(event, ctx.api('property-keys', new URLSearchParams({ event })).catch(() => ['path']));
    return keysCache.get(event);
  };

  const list = h('div', { class: 'steps' });
  const windowSelect = h('select', { class: 'input' }, WINDOWS.map(([value, label]) => h('option', { value, selected: value === windowHours }, label)));
  const groupSelect = h('select', { class: 'input' },
    h('option', { value: 'session', selected: group === 'session' }, 'Mesma sessão'),
    h('option', { value: 'profile', selected: group === 'profile' }, 'Mesmo perfil (entre sessões)'));
  const addStep = h('button', { class: 'button', type: 'button', onclick: () => { draft.push({ event: names[0] ?? '', where: [] }); renderSteps(); } }, '+ Etapa');

  function renderSteps() {
    addStep.disabled = draft.length >= 8;
    list.replaceChildren(...draft.map((step, index) => {
      const conditions = h('div', { class: 'step-fields' });
      const select = h('select', { class: 'input', 'aria-label': 'Evento da etapa ' + (index + 1),
        onchange: () => { step.event = select.value; step.where = []; renderSteps(); } },
        [...new Set([step.event, ...names])].filter(Boolean).map(name => h('option', { value: name, selected: name === step.event }, name)));
      conditions.append(select);
      step.where.forEach((condition, conditionIndex) => {
        const keySelect = h('select', { class: 'input', 'aria-label': 'Propriedade', onchange: () => { condition.key = keySelect.value; } },
          h('option', { value: condition.key }, condition.key || 'propriedade'));
        keys(step.event).then(options => keySelect.replaceChildren(...[...new Set([condition.key, ...options])].filter(Boolean)
          .map(key => h('option', { value: key, selected: key === condition.key }, key))));
        const value = h('input', { class: 'input', type: 'text', placeholder: 'valor', value: condition.value ?? '', 'aria-label': 'Valor',
          oninput: () => { condition.value = value.value; } });
        conditions.append(h('div', { class: 'condition' }, keySelect, value,
          h('button', { class: 'button', type: 'button', 'aria-label': 'Remover condição', onclick: () => { step.where.splice(conditionIndex, 1); renderSteps(); } }, '×')));
      });
      if (step.where.length < 3) conditions.append(h('div', {}, h('button', { class: 'link', type: 'button',
        onclick: async () => { const options = await keys(step.event); step.where.push({ key: options[0] ?? 'path', value: '' }); renderSteps(); } }, '+ condição')));
      return h('div', { class: 'step' }, h('span', { class: 'step-index' }, index + 1), conditions,
        h('button', { class: 'button', type: 'button', disabled: draft.length <= 2, 'aria-label': 'Remover etapa ' + (index + 1),
          onclick: () => { draft.splice(index, 1); renderSteps(); } }, 'Remover'));
    }));
  }
  renderSteps();

  const builder = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Etapas do funil'), h('span', { class: 'muted' }, 'Ordem estrita, dentro da janela de conversão')),
    h('form', { class: 'card-body', onsubmit: event => {
      event.preventDefault();
      const clean = draft.map(step => ({ event: step.event, where: step.where.filter(item => item.key && item.value !== '') }));
      ctx.update({ steps: JSON.stringify(clean), window: windowSelect.value, group: groupSelect.value });
    } }, list,
      h('div', { class: 'builder-footer' }, addStep,
        h('label', {}, 'Janela de conversão', windowSelect),
        h('label', {}, 'Contar conversões na', groupSelect),
        h('button', { class: 'button primary', type: 'submit' }, 'Calcular funil'))));

  const params = ctx.rangeParams({ steps: JSON.stringify(steps), window: windowHours, group });
  let result;
  try { result = await ctx.api('funnel', params); }
  catch (error) { return h('div', {}, pageHead('Funis'), builder, h('div', { class: 'error', style: { marginTop: '16px' } }, error.message)); }
  const first = result.steps[0].count;
  const last = result.steps[result.steps.length - 1].count;
  const worst = result.steps.slice(1).reduce((best, step, index) => (100 - step.stepConversion > 100 - best.step.stepConversion ? { step, index: index + 1 } : best), { step: result.steps[1], index: 1 });
  const unit = group === 'profile' ? 'perfis' : 'sessões';
  const summary = h('div', { class: 'tiles', style: { marginTop: '16px' } },
    h('div', { class: 'tile static' }, h('span', { class: 'label' }, 'Entraram no funil'), h('span', { class: 'value num' }, format.full(first)), h('span', { class: 'muted' }, unit)),
    h('div', { class: 'tile static' }, h('span', { class: 'label' }, 'Concluíram'), h('span', { class: 'value num' }, format.full(last)), h('span', { class: 'muted' }, unit)),
    h('div', { class: 'tile static' }, h('span', { class: 'label' }, 'Conversão total'), h('span', { class: 'value num' }, format.percent(first ? (last / first) * 100 : 0)), h('span', { class: 'muted' }, 'da primeira à última etapa')),
    h('div', { class: 'tile static' }, h('span', { class: 'label' }, 'Maior perda'), h('span', { class: 'value num' }, format.percent(100 - worst.step.stepConversion)),
      h('span', { class: 'muted' }, 'entre as etapas ' + worst.index + ' e ' + (worst.index + 1))));
  const chart = first ? funnelChart(result.steps, {
    label: step => stepLabel(step),
    onDrop: (step, index) => {
      if (index === result.steps.length - 1) return null;
      const nextStep = result.steps[index + 1];
      return h('div', { class: 'funnel-drop' },
        h('span', {}, h('span', { 'aria-hidden': 'true' }, '↓ '), format.full(step.dropoff) + ' não avançaram (' + format.percent(step.count ? (step.dropoff / step.count) * 100 : 0) + ')'),
        nextStep.medianSeconds !== null ? h('span', {}, 'mediana até a próxima etapa: ' + format.duration(nextStep.medianSeconds)) : null,
        step.dropped.length ? h('span', { class: 'people' }, step.dropped.map(row => h('a', { href: ctx.link('profile', row.id, new URLSearchParams()), title: 'Ver jornada' }, row.identified ? personName({ ...row, profile_id: row.id }) : 'Anônimo ' + row.id.slice(0, 4)))) : null);
    }
  }) : empty('Nenhuma ' + (group === 'profile' ? 'pessoa' : 'sessão') + ' realizou a primeira etapa no período.');
  return h('div', {}, pageHead('Funis'), builder, summary,
    h('section', { class: 'card', style: { marginTop: '16px' } },
      h('div', { class: 'card-head' }, h('h2', {}, 'Conversão por etapa'), h('span', { class: 'muted' }, 'Janela de ' + WINDOWS.find(item => item[0] === windowHours)?.[1]?.toLowerCase() ?? windowHours + ' h')),
      h('div', { class: 'card-body' }, chart)));
}

// ---------------------------------------------------------------- perfis

async function profiles(ctx) {
  const kind = ctx.state.params.get('kind') === 'anonymous' ? 'anonymous' : 'identified';
  const q = ctx.state.params.get('q') ?? '';
  const offset = Number(ctx.state.params.get('offset') ?? 0);
  const data = await ctx.api('profiles', new URLSearchParams({ kind, q, offset: String(offset) }));
  const search = h('input', { type: 'search', placeholder: 'Nome, e-mail ou identificador', value: q, 'aria-label': 'Buscar perfis', size: 28 });
  const go = changes => ctx.go('profiles', null, new URLSearchParams(Object.entries({ kind, q, ...changes }).filter(([, value]) => value)));
  const tabs = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Tipo de perfil' },
    h('button', { type: 'button', 'aria-pressed': String(kind === 'identified'), onclick: () => go({ kind: 'identified', offset: '' }) }, 'Identificados'),
    h('button', { type: 'button', 'aria-pressed': String(kind === 'anonymous'), onclick: () => go({ kind: 'anonymous', offset: '' }) }, 'Anônimos'));
  const form = h('form', { class: 'filters', style: { margin: 0 }, onsubmit: event => { event.preventDefault(); go({ q: search.value.trim(), offset: '' }); } },
    search, h('button', { class: 'button', type: 'submit' }, 'Buscar'));
  const table = data.rows.length ? h('div', { class: 'table-scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Perfil'), h('th', { class: 'r' }, 'Sessões'), h('th', { class: 'r' }, 'Eventos'), h('th', {}, 'Primeira visita'), h('th', {}, 'Última atividade'))),
    h('tbody', {}, data.rows.map(row => h('tr', { class: 'clickable', onclick: event => { if (!event.target.closest('a')) ctx.go('profile', row.id, new URLSearchParams()); } },
      h('td', {}, person(ctx, row, row.id)),
      h('td', { class: 'r num' }, format.full(row.sessions)), h('td', { class: 'r num' }, format.full(row.events)),
      h('td', { class: 'muted' }, format.day(row.first_seen)), h('td', { class: 'muted', title: format.dateTime(row.last_seen) }, format.relative(row.last_seen)))))))
    : empty(q ? 'Nenhum perfil encontrado.' : 'Nenhum perfil ainda.');
  const pager = h('div', { class: 'pager' },
    h('span', { class: 'muted num' }, data.total ? `${offset + 1}–${Math.min(offset + 50, data.total)} de ${format.full(data.total)}` : '0 perfis'),
    h('div', { class: 'filters', style: { margin: 0 } },
      h('button', { class: 'button', type: 'button', disabled: offset === 0, onclick: () => go({ offset: String(Math.max(0, offset - 50)) }) }, 'Anterior'),
      h('button', { class: 'button', type: 'button', disabled: offset + 50 >= data.total, onclick: () => go({ offset: String(offset + 50) }) }, 'Próxima')));
  return h('div', {}, pageHead('Perfis', tabs, form),
    kind === 'anonymous' ? h('p', { class: 'muted', style: { marginTop: 0 } }, 'Visitantes sem identificação. Sem cookies, o identificador anônimo é renovado a cada dia; a identificação une a navegação anterior ao perfil.') : null,
    h('section', { class: 'card' }, table, pager));
}

// Linha do tempo agrupada por sessão: sessões mais recentes no topo, eventos de
// cada sessão em ordem cronológica.
function timeline(ctx, rows, sessions, { relative = false } = {}) {
  const byId = new Map(sessions.map(item => [item.id, item]));
  const groups = [];
  for (const row of rows) {
    const key = row.session_id ?? 'server';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row); else groups.push({ key, session: byId.get(row.session_id), rows: [row] });
  }
  return h('div', { class: 'timeline' }, groups.map(group => {
    const ordered = [...group.rows].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
    const session = group.session;
    const start = session?.started_at ?? ordered[0].created_at;
    const head = session
      ? h('div', { class: 'session-head' },
        h('strong', {}, format.longDay(session.started_at) + ' · ' + format.time(session.started_at)),
        h('span', { class: 'meta' },
          h('span', {}, 'Origem: ' + session.referrer_name + (session.utm_campaign ? ' / ' + session.utm_campaign : '')),
          h('span', {}, format.duration((session.ended_at - session.started_at) / 1000)),
          h('span', {}, [session.device, session.browser].filter(Boolean).join(' · ')),
          relative ? null : h('a', { class: 'link', href: ctx.link('sessions', session.id, new URLSearchParams()) }, 'Abrir sessão')))
      : h('div', { class: 'session-head' }, h('strong', {}, 'Eventos de servidor'), h('span', { class: 'meta' }, 'Recebidos fora de uma sessão de navegação'));
    return h('section', { class: 'session-block' }, head, h('ol', { class: 'session-events' }, ordered.map(row => {
      const detail = row.name === 'page_view' ? row.path : summarize(row.properties);
      return h('li', { class: row.name === 'page_view' ? 'pageview' : 'custom', title: summarize(row.properties, 10) || null },
        h('time', { datetime: new Date(row.created_at).toISOString() }, relative ? '+' + format.duration((row.created_at - start) / 1000) : format.time(row.created_at)),
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('span', { class: 'what' }, h('span', { class: 'event-name' }, row.name), row.server ? [' ', h('span', { class: 'badge' }, 'servidor')] : null,
          detail ? h('small', {}, detail) : null));
    })));
  }));
}

async function profile(ctx) {
  const id = ctx.state.id;
  const [found, journey] = await Promise.all([
    ctx.api('profiles/' + encodeURIComponent(id)),
    ctx.api('journey', new URLSearchParams({ profile: id, limit: '150' }))
  ]);
  const rows = [...journey.rows];
  const sessions = [...journey.sessions];
  let next = journey.next;
  const holder = h('div', {}, rows.length ? timeline(ctx, rows, sessions) : empty('Sem eventos.'));
  const more = h('button', { class: 'button', type: 'button', hidden: !next, onclick: async () => {
    more.disabled = true;
    try {
      const page = await ctx.api('journey', new URLSearchParams({ profile: id, limit: '150', before: next }));
      rows.push(...page.rows); sessions.push(...page.sessions); next = page.next;
      holder.replaceChildren(timeline(ctx, rows, sessions));
      more.hidden = !next;
    } finally { more.disabled = false; }
  } }, 'Carregar eventos anteriores');
  const tiles = h('div', { class: 'tiles' },
    [['Sessões', format.full(found.metrics.sessions)], ['Eventos', format.full(found.metrics.events)], ['Visualizações', format.full(found.metrics.pageviews)],
      ['Duração média', format.duration(found.metrics.duration)], ['Primeira visita', format.day(found.first_seen)], ['Última atividade', format.relative(found.last_seen)]]
      .map(([label, value]) => h('div', { class: 'tile static' }, h('span', { class: 'label' }, label), h('span', { class: 'value num' }, value))));
  const maxEvent = Math.max(...found.topEvents.map(item => item.count), 1);
  const side = h('div', { class: 'stack' },
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Propriedades')), h('div', { class: 'card-body' },
      propertyList([['Identificador', found.id], ['E-mail', found.email], ...Object.entries(found.properties)]))),
    found.last ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Último acesso')), h('div', { class: 'card-body' },
      propertyList([['Dispositivo', found.last.device], ['Navegador', found.last.browser], ['Sistema', found.last.os], ['Origem', found.last.referrer_name]]))) : null,
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Eventos mais frequentes')),
      h('table', {}, h('tbody', {}, found.topEvents.map(item => h('tr', { class: 'clickable', onclick: () => ctx.go('events', null, new URLSearchParams({ range: '90d', profile: id, event: item.name })) },
        h('td', { class: 'bar-cell' }, h('i', { class: 'fill', style: { width: (item.count / maxEvent) * 100 + '%' } }), h('span', {}, item.name)),
        h('td', { class: 'r num' }, format.full(item.count))))))));
  return h('div', {},
    h('div', { class: 'profile-head' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(found)),
      h('div', {}, h('h1', {}, personName(found)), h('span', { class: 'muted' }, found.email ?? found.id, ' ', h('span', { class: 'badge' }, found.identified ? 'Identificado' : 'Anônimo')))),
    tiles,
    h('div', { class: 'layout-detail' },
      h('section', {}, h('div', { class: 'page-title', style: { margin: '0 0 10px' } }, h('h2', { style: { margin: 0, fontSize: '16px' } }, 'Jornada'),
        h('a', { class: 'link', href: ctx.link('events', null, new URLSearchParams({ range: 'all', profile: id })) }, 'Ver como lista de eventos')),
        holder, h('div', { style: { marginTop: '12px' } }, more)),
      side));
}

// ---------------------------------------------------------------- sessões

async function sessions(ctx) {
  if (ctx.state.id) return sessionDetail(ctx);
  const profileFilter = ctx.state.params.get('profile');
  const params = ctx.rangeParams(profileFilter ? { profile: profileFilter } : {});
  const page = await ctx.api('sessions', params);
  const rowsOf = list => list.map(row => h('tr', { class: 'clickable', onclick: event => { if (!event.target.closest('a')) ctx.go('sessions', row.id, new URLSearchParams()); } },
    h('td', { class: 'num muted', style: { whiteSpace: 'nowrap' } }, format.dateTime(row.started_at)),
    h('td', {}, person(ctx, row)),
    h('td', {}, row.referrer_name, row.utm_campaign ? h('div', { class: 'muted', style: { fontSize: '12px' } }, row.utm_campaign) : null),
    h('td', { style: { overflowWrap: 'anywhere' } }, row.entry_path ?? '—', h('div', { class: 'muted', style: { fontSize: '12px' } }, '→ ' + (row.exit_path ?? '—'))),
    h('td', { class: 'r num' }, format.full(row.pageviews)),
    h('td', { class: 'r num' }, format.duration((row.ended_at - row.started_at) / 1000)),
    h('td', { class: 'muted' }, [row.device, row.browser].filter(Boolean).join(' · '))));
  const tbody = h('tbody', {}, rowsOf(page.rows));
  let next = page.next;
  const more = h('button', { class: 'button', type: 'button', onclick: async () => {
    more.disabled = true;
    try {
      const nextPage = await ctx.api('sessions', new URLSearchParams([...params, ['before', next]]));
      tbody.append(...rowsOf(nextPage.rows)); next = nextPage.next; pager.hidden = !next;
    } finally { more.disabled = false; }
  } }, 'Carregar mais');
  const pager = h('div', { class: 'pager', hidden: !next }, h('span', { class: 'muted' }, 'Mais recentes primeiro'), more);
  const chip = profileFilter ? h('span', { class: 'chip' }, h('span', {}, 'Perfil: '), h('b', {}, profileFilter.slice(0, 18)),
    h('button', { type: 'button', 'aria-label': 'Remover filtro', onclick: () => ctx.update({ profile: null }) }, '×')) : null;
  return h('div', {}, pageHead('Sessões', chip), h('section', { class: 'card' }, page.rows.length ? h('div', { class: 'table-scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Início'), h('th', {}, 'Perfil'), h('th', {}, 'Origem'), h('th', {}, 'Entrada → saída'), h('th', { class: 'r' }, 'Páginas'), h('th', { class: 'r' }, 'Duração'), h('th', {}, 'Dispositivo'))),
    tbody)) : empty('Nenhuma sessão no período.'), pager));
}

async function sessionDetail(ctx) {
  const found = await ctx.api('sessions/' + encodeURIComponent(ctx.state.id));
  const tiles = h('div', { class: 'tiles' },
    [['Início', format.dateTime(found.started_at)], ['Duração', format.duration((found.ended_at - found.started_at) / 1000)], ['Páginas', format.full(found.pageviews)],
      ['Eventos', format.full(found.events.length)], ['Origem', found.referrer_name], ['Dispositivo', [found.device, found.browser].filter(Boolean).join(' · ')]]
      .map(([label, value]) => h('div', { class: 'tile static' }, h('span', { class: 'label' }, label), h('span', { class: 'value', style: { fontSize: '17px' } }, value))));
  const details = propertyList([['Entrada', found.entry_path], ['Saída', found.exit_path], ['Referenciador', found.referrer], ['Tipo de origem', TYPE_LABELS[found.referrer_type] ?? found.referrer_type],
    ['utm_source', found.utm_source], ['utm_medium', found.utm_medium], ['Campanha', found.utm_campaign], ['Sistema', found.os], ['Idioma', found.language]]);
  return h('div', {}, pageHead('Sessão', h('a', { class: 'button', href: ctx.link('sessions', null, new URLSearchParams({ range: '30d' })) }, '← Sessões')),
    h('div', { class: 'profile-head' }, person(ctx, found)),
    tiles,
    h('div', { class: 'layout-detail' },
      h('section', {}, timeline(ctx, [...found.events].reverse(), [found], { relative: true })),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Contexto')), h('div', { class: 'card-body' }, details))));
}

// ---------------------------------------------------------------- instalação

async function setup(ctx) {
  const clients = await ctx.api('clients');
  const origin = location.origin;
  const browser = clients.find(item => !item.server);
  const server = clients.find(item => item.server);
  const code = text => h('pre', {}, h('code', {}, text));
  return h('div', { class: 'setup' }, pageHead('Instalação'),
    h('div', { class: 'stack' },
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Clientes de coleta')),
        clients.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Nome'), h('th', {}, 'Tipo'), h('th', {}, 'Identificador'), h('th', {}, 'Origens permitidas'))),
          h('tbody', {}, clients.map(item => h('tr', {}, h('td', {}, item.name), h('td', {}, item.server ? 'Servidor (segredo)' : 'Navegador'),
            h('td', {}, h('code', {}, item.id)), h('td', { class: 'muted' }, item.server ? '—' : item.origins.join(', '))))))
          : empty('Nenhum cliente. Crie com node analytics/cli.ts client:create.')),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Site ou aplicação web')), h('div', { class: 'card-body' },
        h('p', {}, 'O script registra page_view automaticamente, inclusive em navegação de página única, e respeita o sinal Global Privacy Control do navegador. Não grava cookies nem armazenamento local.'),
        code(`<script src="${origin}/tracker.js" data-client="${browser?.id ?? 'ID_DO_CLIENTE'}" defer></script>

<script>
  // Depois do login: une a navegação anônima ao perfil.
  avilaAnalytics.identify({ profileId: 'sub-do-auth', firstName: 'Ana', email: 'ana@example.com' });

  // Eventos de produto com propriedades simples (texto, número, booleano).
  avilaAnalytics.track('lesson_completed', { course: 'topografia-com-drone', lesson: 3 });
</script>`))),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Servidor')), h('div', { class: 'card-body' },
        h('p', {}, 'Eventos confirmados no servidor, como pagamento aprovado, usam o cliente com segredo e exigem profileId. Se o perfil estiver com uma sessão aberta, o evento entra nela.'),
        code(`curl -X POST ${origin}/api/track \\
  -H 'Content-Type: application/json' \\
  -H 'analytics-client-id: ${server?.id ?? 'ID_DO_CLIENTE_SERVIDOR'}' \\
  -H "analytics-client-secret: $ANALYTICS_CLIENT_SECRET" \\
  -d '{"type":"track","payload":{"name":"purchase_completed","profileId":"sub-do-auth","properties":{"value":497}}}'`))),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Privacidade')), h('div', { class: 'card-body' },
        h('p', {}, 'O IP não é armazenado. O visitante anônimo é um hash do IP e do navegador com um sal diário que é descartado no dia seguinte. Perfis identificados podem ser removidos com node analytics/cli.ts profile:delete.')))));
}

export const views = { overview, events, funnels, profiles, profile, sessions, setup };
