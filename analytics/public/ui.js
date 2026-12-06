// Utilitários de interface: criação segura de elementos, formatação pt-BR e tooltip.
// Textos vindos dos dados entram sempre como nós de texto, nunca como HTML.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    // Estilos via CSSOM: a política de segurança de conteúdo bloqueia o atributo style.
    else if (key === 'style') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const SVG = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) el.setAttribute(key, String(value));
  append(el, children);
  return el;
}

const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const format = {
  number: n => (Math.abs(n) >= 10000 ? compact.format(n) : integer.format(Math.round(n))),
  full: n => integer.format(Math.round(n)),
  decimal: n => decimal.format(n),
  percent: n => decimal.format(n) + '%',
  duration(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
    const total = Math.round(seconds);
    if (total < 60) return total + 's';
    if (total < 3600) return Math.floor(total / 60) + 'min ' + String(total % 60).padStart(2, '0') + 's';
    if (total < 86400) return Math.floor(total / 3600) + 'h ' + String(Math.floor(total % 3600 / 60)).padStart(2, '0') + 'min';
    return Math.floor(total / 86400) + 'd ' + Math.floor(total % 86400 / 3600) + 'h';
  },
  timezone: 'America/Sao_Paulo',
  date(ts, options) { return new Intl.DateTimeFormat('pt-BR', { timeZone: format.timezone, ...options }).format(ts); },
  dateTime(ts) { return format.date(ts, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); },
  day(ts) { return format.date(ts, { day: 'numeric', month: 'short' }); },
  longDay(ts) { return format.date(ts, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); },
  time(ts) { return format.date(ts, { hour: '2-digit', minute: '2-digit' }); },
  relative(ts, now = Date.now()) {
    const diff = Math.round((now - ts) / 1000);
    if (diff < 60) return 'agora';
    if (diff < 3600) return 'há ' + Math.floor(diff / 60) + ' min';
    if (diff < 86400) return 'há ' + Math.floor(diff / 3600) + ' h';
    if (diff < 30 * 86400) return 'há ' + Math.floor(diff / 86400) + ' d';
    return format.day(ts);
  }
};

export function personName(row) {
  const name = [row.first_name, row.last_name].filter(Boolean).join(' ');
  if (name) return name;
  if (row.identified) return row.email || row.profile_id || row.id;
  return 'Visitante anônimo';
}

export function initials(row) {
  const name = [row.first_name, row.last_name].filter(Boolean).join(' ');
  if (!name) return row.identified ? '#' : '?';
  return name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase();
}

const tooltip = () => document.getElementById('tooltip');

// Valor em destaque e rótulo secundário, com chave de linha na cor da série.
export function showTooltip(clientX, clientY, title, rows) {
  const tip = tooltip();
  tip.replaceChildren(
    h('div', { class: 't-title' }, title),
    ...rows.map(row => h('div', { class: 't-row' },
      row.color ? h('i', { style: { background: row.color } }) : null,
      h('strong', {}, row.value), h('span', { class: 'muted' }, row.label)))
  );
  tip.hidden = false;
  const box = tip.getBoundingClientRect();
  let x = clientX + 14, y = clientY - box.height - 10;
  if (x + box.width > innerWidth - 8) x = clientX - box.width - 14;
  if (y < 8) y = clientY + 16;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = y + 'px';
}

export function hideTooltip() { tooltip().hidden = true; }
