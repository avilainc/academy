import type { DatabaseSync } from 'node:sqlite';

import { evaluate, median, type FunnelEvent, type FunnelStep } from './funnel.ts';
import { PROPERTY_KEY, InvalidPayload } from './store.ts';

const HOUR = 3_600_000;
const DAY = 86_400_000;

// Filtros de sessão aceitos na barra superior. A chave vira coluna fixa: nunca
// interpolamos texto vindo da requisição no SQL.
const SESSION_FILTERS: Record<string, string> = {
  referrer_name: 's.referrer_name', referrer_type: 's.referrer_type', utm_source: 's.utm_source',
  utm_medium: 's.utm_medium', utm_campaign: 's.utm_campaign', device: 's.device', browser: 's.browser',
  os: 's.os', entry_path: 's.entry_path', exit_path: 's.exit_path'
};
export const FILTER_KEYS = [...Object.keys(SESSION_FILTERS), 'path'];

export type Filters = Record<string, string>;

export function timezoneOffset(timezone: string, at: number) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
    .formatToParts(at).find(part => part.type === 'timeZoneName')?.value ?? 'GMT';
  const match = name.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  if (!match) return 0;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * HOUR + Number(match[3] ?? 0) * 60_000);
}

export interface Range { from: number; to: number; interval: 'hour' | 'day'; size: number; previous: { from: number; to: number }; buckets: number[]; offset: number }

// O deslocamento do fuso é calculado no início do período e mantido constante.
// Fusos com horário de verão podem deslocar em uma hora os baldes posteriores à troca.
export function resolveRange(params: URLSearchParams, timezone: string, now = Date.now()): Range {
  const offset = timezoneOffset(timezone, now);
  const today = Math.floor((now + offset) / DAY) * DAY - offset;
  const preset = params.get('range') ?? '30d';
  let from: number, to: number, interval: 'hour' | 'day';
  if (preset === 'today') { from = today; to = today + DAY; interval = 'hour'; }
  else if (preset === '24h') { to = Math.floor(now / HOUR) * HOUR + HOUR; from = to - DAY; interval = 'hour'; }
  else if (/^(7|14|30|90|180)d$/.test(preset)) { const days = parseInt(preset); from = today - (days - 1) * DAY; to = today + DAY; interval = 'day'; }
  else if (preset === 'custom') {
    const date = (value: string | null) => {
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new InvalidPayload('data inválida');
      return Date.parse(value + 'T00:00:00Z') - offset;
    };
    from = date(params.get('from')); to = date(params.get('to')) + DAY;
    if (to <= from || to - from > 366 * DAY) throw new InvalidPayload('período inválido');
    interval = to - from <= 2 * DAY ? 'hour' : 'day';
  } else throw new InvalidPayload('período inválido');
  const requested = params.get('interval');
  if (requested === 'hour' && to - from <= 31 * DAY) interval = 'hour';
  if (requested === 'day' && to - from > DAY) interval = 'day';
  const size = interval === 'hour' ? HOUR : DAY;
  const buckets: number[] = [];
  for (let t = from; t < to; t += size) buckets.push(t);
  // Comparação justa: se o período atual ainda não terminou, o anterior cobre o
  // mesmo tempo decorrido, e não o período inteiro.
  const elapsed = Math.min(to, Math.max(now, from)) - from;
  const start = from - (to - from);
  return { from, to, interval, size, previous: { from: start, to: start + elapsed }, buckets, offset };
}

export function parseFilters(params: URLSearchParams): Filters {
  const filters: Filters = {};
  for (const key of FILTER_KEYS) {
    const value = params.get('f.' + key);
    if (value !== null && value !== '') filters[key] = value.slice(0, 512);
  }
  return filters;
}

function sessionWhere(filters: Filters) {
  const clauses: string[] = [];
  const params: string[] = [];
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'path') {
      clauses.push(`EXISTS (SELECT 1 FROM events fe WHERE fe.session_id=s.id AND fe.name='page_view' AND fe.path=?)`);
    } else if (SESSION_FILTERS[key]) {
      clauses.push(`${SESSION_FILTERS[key]}=?`);
    } else continue;
    params.push(value);
  }
  return { sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '', params };
}

function propertyPath(key: string) {
  if (!PROPERTY_KEY.test(key)) throw new InvalidPayload('propriedade inválida');
  return '$."' + key + '"';
}

export function analytics(db: DatabaseSync) {
  const all = (sql: string, ...params: any[]) => db.prepare(sql).all(...params) as any[];
  const get = (sql: string, ...params: any[]) => db.prepare(sql).get(...params) as any;

  function project(id: string) {
    return get('SELECT id,name,timezone FROM projects WHERE id=?', id);
  }

  function projects() {
    return all('SELECT id,name,timezone FROM projects ORDER BY created,id');
  }

  function totals(projectId: string, from: number, to: number, filters: Filters) {
    const where = sessionWhere(filters);
    const pageviews = filters.path
      ? `(SELECT COUNT(*) FROM events pe WHERE pe.session_id=s.id AND pe.name='page_view' AND pe.path=?)` : 's.pageviews';
    const head = filters.path ? [filters.path] : [];
    return {
      select: `COUNT(*) AS sessions, COUNT(DISTINCT s.profile_id) AS visitors, COALESCE(SUM(${pageviews}),0) AS pageviews,
        AVG(CASE WHEN s.pageviews<=1 THEN 1.0 ELSE 0 END) AS bounce, AVG(s.ended_at-s.started_at) AS duration`,
      from: `FROM sessions s WHERE s.project_id=? AND s.started_at>=? AND s.started_at<?${where.sql}`,
      params: [...head, projectId, from, to, ...where.params]
    };
  }

  function metrics(row: any) {
    const sessions = Number(row?.sessions ?? 0);
    const pageviews = Number(row?.pageviews ?? 0);
    return {
      visitors: Number(row?.visitors ?? 0), sessions, pageviews,
      pagesPerSession: sessions ? pageviews / sessions : 0,
      bounceRate: sessions ? Number(row.bounce) * 100 : 0,
      duration: sessions ? Number(row.duration) / 1000 : 0
    };
  }

  function overview(projectId: string, range: Range, filters: Filters) {
    const current = totals(projectId, range.from, range.to, filters);
    const previous = totals(projectId, range.previous.from, range.previous.to, filters);
    const series = all(`SELECT CAST((s.started_at-?)/? AS INTEGER) AS bucket, ${current.select} ${current.from} GROUP BY bucket`,
      range.from, range.size, ...current.params);
    const previousSeries = all(`SELECT CAST((s.started_at-?)/? AS INTEGER) AS bucket, ${previous.select} ${previous.from} GROUP BY bucket`,
      range.previous.from, range.size, ...previous.params);
    const byBucket = (rows: any[]) => {
      const map = new Map(rows.map(row => [row.bucket, metrics(row)]));
      return range.buckets.map((t, index) => ({ t, ...(map.get(index) ?? metrics(null)) }));
    };
    return {
      range: { from: range.from, to: range.to, interval: range.interval, offset: range.offset },
      current: metrics(get(`SELECT ${current.select} ${current.from}`, ...current.params)),
      previous: metrics(get(`SELECT ${previous.select} ${previous.from}`, ...previous.params)),
      series: byBucket(series),
      previousSeries: byBucket(previousSeries)
    };
  }

  const BREAKDOWNS: Record<string, { column: string; fallback?: string; source: 'sessions' | 'pages' }> = {
    referrer_name: { column: 's.referrer_name', source: 'sessions' },
    referrer_type: { column: 's.referrer_type', source: 'sessions' },
    utm_source: { column: 's.utm_source', fallback: '(sem utm_source)', source: 'sessions' },
    utm_campaign: { column: 's.utm_campaign', fallback: '(sem campanha)', source: 'sessions' },
    device: { column: 's.device', source: 'sessions' },
    browser: { column: 's.browser', source: 'sessions' },
    os: { column: 's.os', source: 'sessions' },
    entry_path: { column: 's.entry_path', fallback: '(desconhecida)', source: 'sessions' },
    exit_path: { column: 's.exit_path', fallback: '(desconhecida)', source: 'sessions' },
    path: { column: 'e.path', fallback: '(sem caminho)', source: 'pages' }
  };

  function breakdown(projectId: string, range: Range, filters: Filters, dimension: string) {
    const spec = BREAKDOWNS[dimension];
    if (!spec) throw new InvalidPayload('dimensão inválida');
    const where = sessionWhere(filters);
    const label = `COALESCE(${spec.column}, '${spec.fallback ?? '(não informado)'}')`;
    if (spec.source === 'pages') {
      const pathFilter = filters.path ? ' AND e.path=?' : '';
      const rows = all(`SELECT ${label} AS label, COUNT(*) AS primary_value, COUNT(DISTINCT e.session_id) AS secondary_value
        FROM events e JOIN sessions s ON s.id=e.session_id
        WHERE e.project_id=? AND e.name='page_view' AND e.created_at>=? AND e.created_at<?${pathFilter}${where.sql}
        GROUP BY label ORDER BY primary_value DESC, label LIMIT 100`,
        projectId, range.from, range.to, ...(filters.path ? [filters.path] : []), ...where.params);
      return { dimension, columns: ['Visualizações', 'Sessões'], rows };
    }
    const rows = all(`SELECT ${label} AS label, COUNT(*) AS primary_value, COUNT(DISTINCT s.profile_id) AS secondary_value
      FROM sessions s WHERE s.project_id=? AND s.started_at>=? AND s.started_at<?${where.sql}
      GROUP BY label ORDER BY primary_value DESC, label LIMIT 100`, projectId, range.from, range.to, ...where.params);
    return { dimension, columns: ['Sessões', 'Visitantes'], rows };
  }

  function realtime(projectId: string, now = Date.now()) {
    const from = now - 30 * 60_000;
    const visitors = get(`SELECT COUNT(DISTINCT COALESCE(device_id, profile_id)) AS n FROM events WHERE project_id=? AND created_at>=?`, projectId, from).n;
    const rows = all(`SELECT CAST((created_at-?)/60000 AS INTEGER) AS minute, COUNT(*) AS n FROM events
      WHERE project_id=? AND created_at>=? GROUP BY minute`, from, projectId, from);
    const counts = new Array(30).fill(0);
    for (const row of rows) if (row.minute >= 0 && row.minute < 30) counts[row.minute] = row.n;
    const pages = all(`SELECT path AS label, COUNT(DISTINCT COALESCE(device_id, profile_id)) AS n FROM events
      WHERE project_id=? AND created_at>=? AND name='page_view' AND path IS NOT NULL GROUP BY label ORDER BY n DESC LIMIT 5`, projectId, from);
    return { visitors, counts, pages };
  }

  function eventWhere(projectId: string, params: URLSearchParams, range: Range | null) {
    const clauses = ['e.project_id=?'];
    const values: any[] = [projectId];
    if (range) { clauses.push('e.created_at>=? AND e.created_at<?'); values.push(range.from, range.to); }
    const names = params.getAll('event').filter(Boolean).slice(0, 20);
    if (names.length) { clauses.push(`e.name IN (${names.map(() => '?').join(',')})`); values.push(...names); }
    for (const [key, column] of [['profile', 'e.profile_id'], ['session', 'e.session_id'], ['path', 'e.path']] as const) {
      const value = params.get(key);
      if (value) { clauses.push(`${column}=?`); values.push(value.slice(0, 512)); }
    }
    const property = params.get('prop');
    if (property) {
      const index = property.indexOf('=');
      if (index < 1) throw new InvalidPayload('filtro de propriedade deve ser chave=valor');
      const key = property.slice(0, index).trim();
      const value = property.slice(index + 1).trim();
      const alternatives = value === 'true' ? ['true', '1'] : value === 'false' ? ['false', '0'] : [value, value];
      clauses.push(`CAST(json_extract(e.properties, ?) AS TEXT) IN (?, ?)`);
      values.push(propertyPath(key), ...alternatives);
    }
    const filters = parseFilters(params);
    if (Object.keys(filters).length) {
      const where = sessionWhere(filters);
      clauses.push(`e.session_id IN (SELECT s.id FROM sessions s WHERE s.project_id=?${where.sql})`);
      values.push(projectId, ...where.params);
    }
    return { sql: clauses.join(' AND '), values };
  }

  const EVENT_COLUMNS = `e.id, e.name, e.device_id IS NULL AS server, e.profile_id, e.session_id, e.created_at, e.path, e.origin, e.title, e.properties,
    p.first_name, p.last_name, p.email, p.identified, s.device, s.browser, s.os, s.referrer_name`;

  function decorate(rows: any[]) {
    for (const row of rows) row.properties = JSON.parse(row.properties);
    return rows;
  }

  function events(projectId: string, params: URLSearchParams, range: Range | null) {
    const where = eventWhere(projectId, params, range);
    const cursor = params.get('before');
    let cursorSql = '';
    if (cursor) {
      const [time, id] = cursor.split('_');
      if (!/^\d+$/.test(time) || !id) throw new InvalidPayload('cursor inválido');
      cursorSql = ' AND (e.created_at<? OR (e.created_at=? AND e.id<?))';
      where.values.push(Number(time), Number(time), id);
    }
    const limit = Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200);
    const rows = decorate(all(`SELECT ${EVENT_COLUMNS} FROM events e
      LEFT JOIN profiles p ON p.project_id=e.project_id AND p.id=e.profile_id
      LEFT JOIN sessions s ON s.id=e.session_id
      WHERE ${where.sql}${cursorSql} ORDER BY e.created_at DESC, e.id DESC LIMIT ?`, ...where.values, limit + 1));
    const more = rows.length > limit;
    if (more) rows.pop();
    const last = rows[rows.length - 1];
    return { rows, next: more && last ? last.created_at + '_' + last.id : null };
  }

  function eventStats(projectId: string, params: URLSearchParams, range: Range) {
    const where = eventWhere(projectId, params, range);
    const rows = all(`SELECT e.name, COUNT(*) AS count, COUNT(DISTINCT e.profile_id) AS profiles
      FROM events e WHERE ${where.sql} GROUP BY e.name ORDER BY count DESC LIMIT 100`, ...where.values);
    const series = all(`SELECT e.name, CAST((e.created_at-?)/? AS INTEGER) AS bucket, COUNT(*) AS n
      FROM events e WHERE ${where.sql} GROUP BY e.name, bucket`, range.from, range.size, ...where.values);
    const previousWhere = eventWhere(projectId, params, { ...range, from: range.previous.from, to: range.previous.to });
    const previous = new Map(all(`SELECT e.name, COUNT(*) AS count FROM events e WHERE ${previousWhere.sql} GROUP BY e.name`, ...previousWhere.values)
      .map(row => [row.name, row.count]));
    const byName = new Map(rows.map(row => [row.name, { ...row, previous: previous.get(row.name) ?? 0, series: new Array(range.buckets.length).fill(0) }]));
    for (const point of series) {
      const item = byName.get(point.name);
      if (item && point.bucket >= 0 && point.bucket < range.buckets.length) item.series[point.bucket] = point.n;
    }
    return { rows: [...byName.values()], buckets: range.buckets };
  }

  function eventNames(projectId: string) {
    return all(`SELECT name, COUNT(*) AS count FROM events WHERE project_id=? GROUP BY name ORDER BY count DESC LIMIT 200`, projectId);
  }

  function propertyKeys(projectId: string, event: string | null) {
    const rows = all(`SELECT DISTINCT j.key FROM (SELECT properties FROM events WHERE project_id=?${event ? ' AND name=?' : ''}
      ORDER BY created_at DESC LIMIT 2000) e, json_each(e.properties) j ORDER BY j.key LIMIT 200`, ...(event ? [projectId, event] : [projectId]));
    return ['path', ...rows.map(row => row.key)];
  }

  function profiles(projectId: string, params: URLSearchParams) {
    const identified = params.get('kind') === 'anonymous' ? 0 : 1;
    const search = params.get('q')?.trim().slice(0, 100);
    const offset = Math.max(Number(params.get('offset')) || 0, 0);
    const clauses = ['p.project_id=?', 'p.identified=?'];
    const values: any[] = [projectId, identified];
    if (search) {
      clauses.push(`(p.id LIKE ? ESCAPE '\\' OR p.email LIKE ? ESCAPE '\\' OR (COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')) LIKE ? ESCAPE '\\')`);
      const like = '%' + search.replace(/[\\%_]/g, char => '\\' + char) + '%';
      values.push(like, like, like);
    }
    const total = get(`SELECT COUNT(*) AS n FROM profiles p WHERE ${clauses.join(' AND ')}`, ...values).n;
    const rows = all(`SELECT p.id, p.first_name, p.last_name, p.email, p.identified, p.first_seen, p.last_seen, p.properties,
      (SELECT COUNT(*) FROM events e WHERE e.project_id=p.project_id AND e.profile_id=p.id) AS events,
      (SELECT COUNT(*) FROM sessions s WHERE s.project_id=p.project_id AND s.profile_id=p.id) AS sessions
      FROM profiles p WHERE ${clauses.join(' AND ')} ORDER BY p.last_seen DESC, p.id LIMIT 50 OFFSET ?`, ...values, offset);
    for (const row of rows) row.properties = JSON.parse(row.properties);
    return { rows, total, offset };
  }

  function profile(projectId: string, id: string) {
    const found = get('SELECT id, first_name, last_name, email, identified, properties, first_seen, last_seen FROM profiles WHERE project_id=? AND id=?', projectId, id);
    if (!found) return null;
    found.properties = JSON.parse(found.properties);
    const summary = get(`SELECT COUNT(*) AS sessions, COALESCE(SUM(pageviews),0) AS pageviews, AVG(ended_at-started_at) AS duration
      FROM sessions WHERE project_id=? AND profile_id=?`, projectId, id);
    const eventsCount = get('SELECT COUNT(*) AS n FROM events WHERE project_id=? AND profile_id=?', projectId, id).n;
    const topEvents = all(`SELECT name, COUNT(*) AS count FROM events WHERE project_id=? AND profile_id=? GROUP BY name ORDER BY count DESC LIMIT 8`, projectId, id);
    const last = get(`SELECT device, browser, os, referrer_name FROM sessions WHERE project_id=? AND profile_id=? ORDER BY started_at DESC LIMIT 1`, projectId, id);
    return {
      ...found, last: last ?? null, topEvents,
      metrics: { sessions: summary.sessions, pageviews: summary.pageviews, events: eventsCount, duration: summary.duration ? summary.duration / 1000 : 0 }
    };
  }

  // Jornada: eventos do perfil ou da sessão em ordem decrescente, com os dados
  // das sessões envolvidas para agrupar a linha do tempo.
  function journey(projectId: string, params: URLSearchParams) {
    const page = events(projectId, params, null);
    const ids = [...new Set(page.rows.map(row => row.session_id).filter(Boolean))];
    const sessions = ids.length ? all(`SELECT * FROM sessions WHERE project_id=? AND id IN (${ids.map(() => '?').join(',')})`, projectId, ...ids) : [];
    return { ...page, sessions };
  }

  function sessionsList(projectId: string, params: URLSearchParams, range: Range) {
    const where = sessionWhere(parseFilters(params));
    const values: any[] = [projectId, range.from, range.to, ...where.params];
    let cursorSql = '';
    const cursor = params.get('before');
    if (cursor) {
      const [time, id] = cursor.split('_');
      if (!/^\d+$/.test(time) || !id) throw new InvalidPayload('cursor inválido');
      cursorSql = ' AND (s.started_at<? OR (s.started_at=? AND s.id<?))';
      values.push(Number(time), Number(time), id);
    }
    const profileFilter = params.get('profile');
    if (profileFilter) { cursorSql += ' AND s.profile_id=?'; values.push(profileFilter); }
    const rows = all(`SELECT s.*, p.first_name, p.last_name, p.email, p.identified FROM sessions s
      LEFT JOIN profiles p ON p.project_id=s.project_id AND p.id=s.profile_id
      WHERE s.project_id=? AND s.started_at>=? AND s.started_at<?${where.sql}${cursorSql}
      ORDER BY s.started_at DESC, s.id DESC LIMIT 51`, ...values);
    const more = rows.length > 50;
    if (more) rows.pop();
    const last = rows[rows.length - 1];
    return { rows, next: more && last ? last.started_at + '_' + last.id : null };
  }

  function session(projectId: string, id: string) {
    const found = get(`SELECT s.*, p.first_name, p.last_name, p.email, p.identified FROM sessions s
      LEFT JOIN profiles p ON p.project_id=s.project_id AND p.id=s.profile_id WHERE s.project_id=? AND s.id=?`, projectId, id);
    if (!found) return null;
    const rows = decorate(all(`SELECT ${EVENT_COLUMNS} FROM events e
      LEFT JOIN profiles p ON p.project_id=e.project_id AND p.id=e.profile_id
      LEFT JOIN sessions s ON s.id=e.session_id
      WHERE e.project_id=? AND e.session_id=? ORDER BY e.created_at, e.id LIMIT 1000`, projectId, id));
    return { ...found, events: rows };
  }

  function parseSteps(raw: string | null): FunnelStep[] {
    let steps: any;
    try { steps = JSON.parse(raw ?? ''); } catch { throw new InvalidPayload('etapas inválidas'); }
    if (!Array.isArray(steps) || steps.length < 2 || steps.length > 8) throw new InvalidPayload('o funil precisa de 2 a 8 etapas');
    return steps.map(step => {
      if (typeof step?.event !== 'string' || !step.event || step.event.length > 80) throw new InvalidPayload('etapa sem evento');
      const where = Array.isArray(step.where) ? step.where : [];
      if (where.length > 3) throw new InvalidPayload('no máximo 3 condições por etapa');
      return {
        event: step.event,
        where: where.filter((item: any) => item?.key).map((item: any) => {
          if (typeof item.key !== 'string' || (item.key !== 'path' && !PROPERTY_KEY.test(item.key))) throw new InvalidPayload('condição inválida');
          return { key: item.key, value: String(item.value ?? '').slice(0, 512) };
        })
      };
    });
  }

  function funnel(projectId: string, params: URLSearchParams, range: Range) {
    const steps = parseSteps(params.get('steps'));
    const hours = Number(params.get('window') ?? 24);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 90) throw new InvalidPayload('janela inválida');
    const windowMs = hours * HOUR;
    const group = params.get('group') === 'profile' ? 'profile' : 'session';
    const filters = parseFilters(params);
    const where = sessionWhere(filters);
    const names = [...new Set(steps.map(step => step.event))];
    const groupColumn = group === 'profile' ? 'e.profile_id' : 'e.session_id';
    const sessionFilter = Object.keys(filters).length
      ? ` AND e.session_id IN (SELECT s.id FROM sessions s WHERE s.project_id=?${where.sql})` : '';
    const statement = db.prepare(`SELECT ${groupColumn} AS grp, e.profile_id, e.name, e.path, e.properties, e.created_at
      FROM events e WHERE e.project_id=? AND e.created_at>=? AND e.created_at<? AND e.name IN (${names.map(() => '?').join(',')})
      AND ${groupColumn} IS NOT NULL${sessionFilter} ORDER BY grp, e.created_at, e.id`);
    const counts = new Array(steps.length).fill(0);
    const gaps: number[][] = steps.map(() => []);
    const dropped: string[][] = steps.map(() => []);
    let currentGroup: string | null = null;
    let currentProfile = '';
    let buffer: FunnelEvent[] = [];
    const flush = () => {
      if (currentGroup === null) return;
      const { level, times } = evaluate(steps, buffer, windowMs);
      for (let i = 0; i < level; i++) counts[i]++;
      for (let i = 1; i < level; i++) gaps[i].push(times[i] - times[i - 1]);
      if (level > 0 && level < steps.length && dropped[level - 1].length < 200 && !dropped[level - 1].includes(currentProfile)) dropped[level - 1].push(currentProfile);
      buffer = [];
    };
    const values: any[] = [projectId, range.from, range.to, ...names, ...(sessionFilter ? [projectId, ...where.params] : [])];
    for (const row of statement.iterate(...values) as Iterable<any>) {
      if (row.grp !== currentGroup) { flush(); currentGroup = row.grp; }
      currentProfile = row.profile_id;
      buffer.push({ name: row.name, path: row.path, properties: JSON.parse(row.properties), t: row.created_at });
    }
    flush();
    const people = new Map<string, any>();
    const ids = [...new Set(dropped.flat())];
    if (ids.length) {
      for (const row of all(`SELECT id, first_name, last_name, email, identified FROM profiles WHERE project_id=? AND id IN (${ids.map(() => '?').join(',')})`, projectId, ...ids))
        people.set(row.id, row);
    }
    return {
      group, window: hours,
      steps: steps.map((step, index) => ({
        ...step,
        count: counts[index],
        conversion: counts[0] ? counts[index] / counts[0] * 100 : 0,
        stepConversion: index === 0 ? 100 : counts[index - 1] ? counts[index] / counts[index - 1] * 100 : 0,
        dropoff: index < steps.length - 1 ? counts[index] - counts[index + 1] : 0,
        medianSeconds: index === 0 || !gaps[index].length ? null : median(gaps[index])! / 1000,
        // Identificados primeiro: são os que permitem abrir uma jornada com contexto.
        dropped: dropped[index].map(id => people.get(id) ?? { id, identified: 0 })
          .sort((a, b) => b.identified - a.identified).slice(0, 12)
      }))
    };
  }

  return { project, projects, overview, breakdown, realtime, events, eventStats, eventNames, propertyKeys, profiles, profile, journey, sessionsList, session, funnel };
}
