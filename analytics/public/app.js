import { h, format, hideTooltip } from './ui.js';
import { views } from './views.js';

// Estado na URL (#/<projeto>/<tela>[/<id>]?parâmetros): toda análise pode ser
// compartilhada ou reaberta com o mesmo período, filtros e configuração.

export const RANGES = [['today', 'Hoje'], ['24h', '24 h'], ['7d', '7 dias'], ['30d', '30 dias'], ['90d', '90 dias']];
export const FILTER_LABELS = {
  referrer_name: 'Origem', referrer_type: 'Tipo de origem', utm_source: 'utm_source', utm_medium: 'utm_medium',
  utm_campaign: 'Campanha', device: 'Dispositivo', browser: 'Navegador', os: 'Sistema',
  entry_path: 'Entrada', exit_path: 'Saída', path: 'Página'
};
const WITH_RANGE = new Set(['overview', 'events', 'funnels', 'sessions']);
const SHARED = key => key === 'range' || key === 'from' || key === 'to' || key.startsWith('f.');

const state = { projects: [], project: null, view: 'overview', id: null, params: new URLSearchParams() };
let renderId = 0;

export async function request(path) {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Falha ao carregar (' + response.status + ')');
  return data;
}

export function api(resource, params = new URLSearchParams()) {
  const query = params.toString();
  return request(`/api/projects/${state.project.id}/${resource}${query ? '?' + query : ''}`);
}

export function shared() {
  const params = new URLSearchParams();
  for (const [key, value] of state.params) if (SHARED(key)) params.set(key, value);
  return params;
}

export function link(view, id = null, params = shared()) {
  const query = params.toString();
  return `#/${state.project.id}/${view}${id ? '/' + encodeURIComponent(id) : ''}${query ? '?' + query : ''}`;
}

export function go(view, id = null, params = shared()) {
  location.hash = link(view, id, params);
}

export function update(changes) {
  const params = new URLSearchParams(state.params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, value);
  }
  go(state.view, state.id, params);
}

export function rangeParams(extra = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of state.params) if (SHARED(key) || key === 'interval') params.set(key, value);
  if (!params.has('range')) params.set('range', '30d');
  for (const [key, value] of Object.entries(extra)) if (value !== null && value !== undefined && value !== '') params.set(key, value);
  return params;
}

function parse() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [project, view, ...rest] = path.split('/');
  return { project, view: views[view] ? view : 'overview', id: rest.length ? decodeURIComponent(rest.join('/')) : null, params: new URLSearchParams(query) };
}

function controls() {
  const box = document.getElementById('controls');
  box.replaceChildren();
  if (!WITH_RANGE.has(state.view) || state.id) return;
  const range = state.params.get('range') ?? '30d';
  const presets = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Período' },
    RANGES.map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(range === value),
      onclick: () => update({ range: value, from: null, to: null, interval: null }) }, label)),
    h('button', { type: 'button', 'aria-pressed': String(range === 'custom'), onclick: () => custom.hidden = !custom.hidden }, 'Personalizado'));
  const today = new Date().toISOString().slice(0, 10);
  const from = h('input', { class: 'input', type: 'date', 'aria-label': 'Início', value: state.params.get('from') ?? today, max: today });
  const to = h('input', { class: 'input', type: 'date', 'aria-label': 'Fim', value: state.params.get('to') ?? today, max: today });
  const custom = h('form', { class: 'filters', style: { margin: 0 }, hidden: range !== 'custom',
    onsubmit: event => { event.preventDefault(); update({ range: 'custom', from: from.value, to: to.value, interval: null }); } },
    from, to, h('button', { class: 'button', type: 'submit' }, 'Aplicar'));
  box.append(presets, custom);
  if (state.view === 'overview') {
    const interval = state.params.get('interval') ?? (range === 'today' || range === '24h' ? 'hour' : 'day');
    box.append(h('div', { class: 'segmented', role: 'group', 'aria-label': 'Intervalo' },
      [['hour', 'Hora'], ['day', 'Dia']].map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(interval === value),
        onclick: () => update({ interval: value }) }, label))));
  }
  for (const [key, value] of state.params) {
    if (!key.startsWith('f.')) continue;
    const name = key.slice(2);
    box.append(h('span', { class: 'chip' }, h('span', {}, (FILTER_LABELS[name] ?? name) + ': '), h('b', {}, value),
      h('button', { type: 'button', 'aria-label': 'Remover filtro ' + (FILTER_LABELS[name] ?? name), onclick: () => update({ [key]: null }) }, '×')));
  }
}

function sidebar() {
  const select = document.getElementById('project');
  select.replaceChildren(...state.projects.map(project => h('option', { value: project.id, selected: project.id === state.project.id }, project.name)));
  for (const anchor of document.querySelectorAll('nav a[data-view]')) {
    const view = anchor.dataset.view;
    anchor.href = link(view);
    const current = state.view === view || (view === 'profiles' && state.view === 'profile');
    if (current) anchor.setAttribute('aria-current', 'page'); else anchor.removeAttribute('aria-current');
  }
  document.getElementById('live').href = link('sessions', null, new URLSearchParams({ range: 'today' }));
}

async function render() {
  const parsed = parse();
  const project = state.projects.find(item => item.id === parsed.project);
  if (!project) {
    if (state.projects.length) location.replace(`#/${state.projects[0].id}/overview`);
    return;
  }
  const changedProject = state.project?.id !== project.id;
  Object.assign(state, parsed, { project });
  format.timezone = project.timezone;
  document.title = 'Ávila Analytics · ' + project.name;
  hideTooltip();
  sidebar();
  controls();
  document.getElementById('sidebar').classList.remove('open');
  if (changedProject) live();
  const main = document.getElementById('main');
  const id = ++renderId;
  main.classList.add('is-loading');
  try {
    const node = await views[state.view]({ state, api, link, go, update, rangeParams });
    if (id !== renderId) return;
    main.replaceChildren(node);
  } catch (error) {
    if (id !== renderId) return;
    main.replaceChildren(h('div', { class: 'error', role: 'alert' }, error.message));
  } finally {
    if (id === renderId) main.classList.remove('is-loading');
  }
}

let liveTimer = null;
async function live() {
  clearTimeout(liveTimer);
  const project = state.project?.id;
  try {
    const data = await api('realtime');
    if (project === state.project?.id) document.getElementById('live-count').textContent = format.full(data.visitors);
  } catch { document.getElementById('live-count').textContent = '–'; }
  liveTimer = setTimeout(live, 20000);
}

async function start() {
  document.getElementById('project').addEventListener('change', event => { location.hash = `#/${event.target.value}/overview`; });
  const toggle = document.getElementById('menu-toggle');
  toggle.addEventListener('click', () => {
    const open = document.getElementById('sidebar').classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  try {
    state.projects = await request('/api/projects');
  } catch (error) {
    document.getElementById('main').replaceChildren(h('div', { class: 'error', role: 'alert' }, error.message));
    return;
  }
  if (!state.projects.length) {
    document.getElementById('main').replaceChildren(h('div', { class: 'card card-body setup' },
      h('h1', {}, 'Nenhum projeto'), h('p', {}, 'Crie um projeto com node analytics/cli.ts project:create ou gere a demonstração com npm run analytics:seed.')));
    return;
  }
  addEventListener('hashchange', render);
  render();
}

start();
