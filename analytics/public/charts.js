import { h, s, showTooltip, hideTooltip } from './ui.js';

// Paleta: uma série principal em azul e o período anterior em cinza de apoio.
// A rampa ordinal do funil usa passos azuis que mantêm contraste nos dois temas.
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const RAMP = ['#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3'];

export function niceScale(max, count = 4) {
  if (!(max > 0)) return { max: count, step: 1 };
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(candidate => candidate >= raw);
  return { max: step * Math.ceil(max / step), step };
}

// Caminho de barra com extremidade de dados arredondada (4px) e base reta.
function barPath(x, y, width, height, radius = 4) {
  const r = Math.min(radius, width / 2, height);
  if (height <= 0) return '';
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

export function sparkBars(values, { width = 140, height = 26, label = '' } = {}) {
  const n = values.length;
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label, class: 'spark' });
  if (!n) return svg;
  const max = Math.max(...values, 1);
  const gap = 2;
  const barWidth = Math.max(1, Math.min(8, (width - gap * (n - 1)) / n));
  const offset = width - (barWidth * n + gap * (n - 1));
  values.forEach((value, index) => {
    const barHeight = Math.max(value > 0 ? 2 : 1, (value / max) * height);
    const x = offset + index * (barWidth + gap);
    svg.append(s('path', { d: barPath(x, height - barHeight, barWidth, barHeight, 2), fill: value > 0 ? css('--series') : css('--grid'), 'fill-opacity': index === n - 1 ? 1 : 0.45 }));
  });
  return svg;
}

// Série temporal com área, período anterior, crosshair e leitura por teclado.
export function areaChart({ points, previous = null, format, title, tickLabel, pointLabel, height = 240 }) {
  const wrap = h('div', { class: 'chart', tabindex: 0, role: 'img', 'aria-label': title + '. Use as setas para ler os valores.' });
  let active = -1;
  let geometry = null;

  function draw() {
    const width = Math.max(wrap.clientWidth, 280);
    const margin = { top: 10, right: 12, bottom: 26, left: 46 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;
    const values = points.map(p => p.v);
    const prior = previous ? previous.map(p => p.v) : [];
    const scale = niceScale(Math.max(...values, ...prior, 0));
    const n = points.length;
    const x = i => margin.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = v => margin.top + plotH - (v / scale.max) * plotH;
    const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, height, 'aria-hidden': 'true' });
    const grid = s('g', { class: 'grid' });
    for (let v = 0; v <= scale.max + 1e-9; v += scale.step) {
      grid.append(s('line', { x1: margin.left, x2: width - margin.right, y1: y(v), y2: y(v) }));
      svg.append(s('text', { x: margin.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, format.axis(v)));
    }
    svg.prepend(grid);
    svg.append(s('g', { class: 'axis' }, s('line', { x1: margin.left, x2: width - margin.right, y1: y(0), y2: y(0) })));
    const ticks = Math.min(n, Math.max(2, Math.floor(plotW / 90)));
    for (let k = 0; k < ticks; k++) {
      const i = ticks === 1 ? 0 : Math.round((k / (ticks - 1)) * (n - 1));
      svg.append(s('text', { x: x(i), y: height - 6, 'text-anchor': k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle' }, tickLabel(points[i].t)));
    }
    const line = list => list.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    if (previous) svg.append(s('path', { d: line(prior), fill: 'none', stroke: css('--previous'), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    if (n > 1) svg.append(s('path', { d: line(values) + `L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`, fill: css('--series-wash') }));
    svg.append(s('path', { d: line(values), fill: 'none', stroke: css('--series'), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = n - 1;
    svg.append(s('circle', { cx: x(last), cy: y(values[last]), r: 4, fill: css('--series'), stroke: css('--surface'), 'stroke-width': 2 }));
    const cursor = s('g', { visibility: 'hidden' });
    const cross = s('line', { class: 'crosshair', y1: margin.top, y2: margin.top + plotH });
    const dotNow = s('circle', { r: 4, fill: css('--series'), stroke: css('--surface'), 'stroke-width': 2 });
    const dotPrev = s('circle', { r: 4, fill: css('--previous'), stroke: css('--surface'), 'stroke-width': 2 });
    cursor.append(cross, ...(previous ? [dotPrev] : []), dotNow);
    svg.append(cursor);
    const hit = s('rect', { x: margin.left - 8, y: 0, width: plotW + 16, height, fill: 'transparent' });
    svg.append(hit);
    geometry = { x, y, n, values, prior, cursor, cross, dotNow, dotPrev, margin, plotW, svg };
    hit.addEventListener('pointermove', event => {
      const box = svg.getBoundingClientRect();
      const px = (event.clientX - box.left) * (width / box.width);
      const i = n === 1 ? 0 : Math.round(((px - margin.left) / plotW) * (n - 1));
      focus(Math.max(0, Math.min(n - 1, i)), event.clientX, event.clientY);
    });
    hit.addEventListener('pointerleave', blur);
    wrap.replaceChildren(svg);
    if (active >= 0) focus(active);
  }

  function focus(i, clientX, clientY) {
    if (!geometry) return;
    active = i;
    const g = geometry;
    const cx = g.x(i);
    g.cross.setAttribute('x1', cx); g.cross.setAttribute('x2', cx);
    g.dotNow.setAttribute('cx', cx); g.dotNow.setAttribute('cy', g.y(g.values[i]));
    if (previous) { g.dotPrev.setAttribute('cx', cx); g.dotPrev.setAttribute('cy', g.y(g.prior[i] ?? 0)); }
    g.cursor.setAttribute('visibility', 'visible');
    const box = g.svg.getBoundingClientRect();
    const scaleX = box.width / Number(g.svg.viewBox.baseVal.width);
    const rows = [{ color: css('--series'), value: format.value(g.values[i]), label: pointLabel(points[i].t) }];
    if (previous) rows.push({ color: css('--previous'), value: format.value(g.prior[i] ?? 0), label: pointLabel(previous[i]?.t) });
    showTooltip(clientX ?? box.left + cx * scaleX, clientY ?? box.top + g.y(g.values[i]) * scaleX, title, rows);
  }

  function blur() {
    active = -1;
    geometry?.cursor.setAttribute('visibility', 'hidden');
    hideTooltip();
  }

  wrap.addEventListener('keydown', event => {
    if (!geometry) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = active < 0 ? geometry.n - 1 : active + (event.key === 'ArrowRight' ? 1 : -1);
      focus(Math.max(0, Math.min(geometry.n - 1, next)));
    } else if (event.key === 'Escape') blur();
  });
  wrap.addEventListener('blur', blur);
  const observer = new ResizeObserver(() => {
    if (!wrap.isConnected) { observer.disconnect(); return; }
    draw();
  });
  observer.observe(wrap);
  return wrap;
}

// Funil horizontal: comprimento relativo à primeira etapa, valor no fim da linha.
export function funnelChart(steps, { label, onDrop }) {
  const max = Math.max(steps[0]?.count ?? 0, 1);
  return h('div', { class: 'funnel' }, steps.map((step, index) => {
    const color = RAMP[Math.min(index, RAMP.length - 1)];
    const bar = h('div', { class: 'funnel-bar', tabindex: 0, style: { width: (step.count / max) * 100 + '%', background: color } });
    const tip = event => {
      const box = bar.getBoundingClientRect();
      showTooltip(event?.clientX ?? box.right, event?.clientY ?? box.top, label(step, index), [
        { color, value: step.count.toLocaleString('pt-BR'), label: 'concluíram a etapa' },
        { value: step.conversion.toFixed(1).replace('.', ',') + '%', label: 'do total que entrou' }
      ]);
    };
    bar.addEventListener('pointermove', tip);
    bar.addEventListener('focus', () => tip());
    bar.addEventListener('pointerleave', hideTooltip);
    bar.addEventListener('blur', hideTooltip);
    return h('div', { class: 'funnel-row' },
      h('div', { class: 'funnel-label' }, h('strong', {}, (index + 1) + '. ' + label(step, index)),
        h('small', {}, index === 0 ? 'Entrada do funil' : step.stepConversion.toFixed(1).replace('.', ',') + '% da etapa anterior')),
      h('div', { class: 'funnel-track' }, bar),
      h('div', { class: 'funnel-stats' }, h('strong', { class: 'num' }, step.count.toLocaleString('pt-BR')),
        h('span', { class: 'muted num' }, step.conversion.toFixed(1).replace('.', ',') + '%')),
      onDrop(step, index));
  }));
}
