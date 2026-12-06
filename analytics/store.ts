import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { classifyReferrer, deviceId, isBot, parseAgent, parsePage } from './context.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;
export const SESSION_TIMEOUT = 30 * MINUTE;
const RESERVED = new Set(['__url', '__referrer', '__title', '__language', '__screen']);
const EVENT_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.:\- ]{0,79}$/u;
export const PROPERTY_KEY = /^[\p{L}\p{N}_][\p{L}\p{N}_.\-]{0,63}$/u;

export class InvalidPayload extends Error {}

export interface Client { id: string; project_id: string; name: string; secret_hash: string | null; origins: string[] }
export interface Context { ip: string; agent: string; now?: number }

export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(resolve(directory, 'analytics.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo', created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL, secret_hash TEXT, origins TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS salts (day INTEGER PRIMARY KEY, salt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL,
      identified INTEGER NOT NULL DEFAULT 0, first_name TEXT, last_name TEXT, email TEXT,
      properties TEXT NOT NULL DEFAULT '{}', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY(project_id, id)
    );
    CREATE INDEX IF NOT EXISTS profiles_seen ON profiles(project_id, identified, last_seen);
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL, profile_id TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      events INTEGER NOT NULL DEFAULT 0, pageviews INTEGER NOT NULL DEFAULT 0,
      entry_path TEXT, exit_path TEXT, referrer TEXT, referrer_name TEXT NOT NULL, referrer_type TEXT NOT NULL,
      utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, device TEXT, os TEXT, browser TEXT, language TEXT
    );
    CREATE INDEX IF NOT EXISTS sessions_started ON sessions(project_id, started_at);
    CREATE INDEX IF NOT EXISTS sessions_device ON sessions(project_id, device_id, ended_at);
    CREATE INDEX IF NOT EXISTS sessions_profile ON sessions(project_id, profile_id, ended_at);
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL, device_id TEXT, profile_id TEXT NOT NULL, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL, origin TEXT, path TEXT, title TEXT, properties TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS events_time ON events(project_id, created_at);
    CREATE INDEX IF NOT EXISTS events_name ON events(project_id, name, created_at);
    CREATE INDEX IF NOT EXISTS events_profile ON events(project_id, profile_id, created_at);
    CREATE INDEX IF NOT EXISTS events_session ON events(session_id, created_at);
    CREATE INDEX IF NOT EXISTS events_device ON events(project_id, device_id);
  `);

  const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

  function salt(day: number) {
    const found = db.prepare('SELECT salt FROM salts WHERE day=?').get(day) as { salt: string } | undefined;
    if (found) return found.salt;
    const value = randomBytes(32).toString('hex');
    db.prepare('INSERT OR IGNORE INTO salts(day,salt) VALUES(?,?)').run(day, value);
    // Sais com mais de um dia deixam de existir: os hashes antigos ficam irreversíveis.
    db.prepare('DELETE FROM salts WHERE day<?').run(day - 1);
    return (db.prepare('SELECT salt FROM salts WHERE day=?').get(day) as { salt: string }).salt;
  }

  function createProject(id: string, name: string, timezone = 'America/Sao_Paulo') {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw new InvalidPayload('identificador do projeto inválido');
    new Intl.DateTimeFormat('pt-BR', { timeZone: timezone });
    db.prepare('INSERT INTO projects(id,name,timezone,created) VALUES(?,?,?,?)').run(id, name, timezone, Date.now());
  }

  function createClient(project: string, name: string, kind: 'browser' | 'server', origins: string[] = []) {
    for (const origin of origins) if (new URL(origin).origin !== origin) throw new InvalidPayload('origem inválida: ' + origin);
    const id = randomUUID();
    const secret = kind === 'server' ? randomBytes(24).toString('base64url') : null;
    db.prepare('INSERT INTO clients(id,project_id,name,secret_hash,origins,created) VALUES(?,?,?,?,?,?)')
      .run(id, project, name, secret && hash(secret), JSON.stringify(kind === 'browser' ? origins : []), Date.now());
    return { id, secret };
  }

  function client(id: string | undefined | null): Client | null {
    if (!id || id.length > 64) return null;
    const row = db.prepare('SELECT id,project_id,name,secret_hash,origins FROM clients WHERE id=?').get(id) as any;
    return row ? { ...row, origins: JSON.parse(row.origins) } : null;
  }

  // Cliente de navegador: autorizado pela origem. Cliente de servidor: pelo segredo.
  function authorize(found: Client | null, origin: string | undefined, secret: string | undefined) {
    if (!found) return false;
    if (found.secret_hash) {
      if (!secret) return false;
      return timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(found.secret_hash));
    }
    return !!origin && found.origins.includes(origin);
  }

  function properties(value: unknown, keep = false) {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) throw new InvalidPayload('properties deve ser um objeto');
    const entries = Object.entries(value);
    if (entries.length > 50) throw new InvalidPayload('no máximo 50 propriedades');
    const clean: Record<string, string | number | boolean | null> = {};
    for (const [key, item] of entries) {
      if (RESERVED.has(key)) { if (keep && typeof item === 'string') clean[key] = item.slice(0, 2048); continue; }
      if (!PROPERTY_KEY.test(key)) throw new InvalidPayload('nome de propriedade inválido: ' + key.slice(0, 64));
      if (typeof item === 'string') clean[key] = item.slice(0, 512);
      else if (typeof item === 'number' && Number.isFinite(item)) clean[key] = item;
      else if (typeof item === 'boolean' || item === null) clean[key] = item;
      else throw new InvalidPayload('valor não suportado em ' + key);
    }
    return clean;
  }

  function profileId(value: unknown, required: boolean) {
    if (value === undefined || value === null || value === '') {
      if (required) throw new InvalidPayload('profileId obrigatório');
      return null;
    }
    const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
    if (typeof id !== 'string' || !id.trim() || id.length > 128) throw new InvalidPayload('profileId inválido');
    return id.trim();
  }

  // Resolve o dispositivo anônimo considerando o sal de hoje e o de ontem, para
  // não partir em duas uma sessão que atravessa a meia-noite UTC.
  function resolveDevice(project: string, ctx: Context, now: number) {
    const day = Math.floor(now / DAY);
    const today = deviceId(salt(day), project, ctx.ip, ctx.agent);
    const yesterday = db.prepare('SELECT salt FROM salts WHERE day=?').get(day - 1) as { salt: string } | undefined;
    if (yesterday) {
      const previous = deviceId(yesterday.salt, project, ctx.ip, ctx.agent);
      const open = db.prepare('SELECT 1 FROM sessions WHERE project_id=? AND device_id=? AND ended_at>=?').get(project, previous, now - SESSION_TIMEOUT);
      if (open) return { device: previous, all: [today, previous] };
      return { device: today, all: [today, previous] };
    }
    return { device: today, all: [today] };
  }

  function touchProfile(project: string, id: string, identified: boolean, now: number) {
    db.prepare(`INSERT INTO profiles(project_id,id,identified,first_seen,last_seen) VALUES(?,?,?,?,?)
      ON CONFLICT(project_id,id) DO UPDATE SET identified=max(identified,excluded.identified),
      first_seen=min(first_seen,excluded.first_seen), last_seen=max(last_seen,excluded.last_seen)`)
      .run(project, id, Number(identified), now, now);
  }

  function track(found: Client, payload: any, ctx: Context) {
    const now = ctx.now ?? Date.now();
    const server = !!found.secret_hash;
    const project = found.project_id;
    if (typeof payload?.name !== 'string' || !EVENT_NAME.test(payload.name)) throw new InvalidPayload('nome de evento inválido');
    const props = properties(payload.properties, true);
    const explicit = profileId(payload.profileId, server);
    if (!server && isBot(ctx.agent)) return { ignored: 'bot' };

    const page = parsePage(props.__url as string | undefined);
    const title = typeof props.__title === 'string' ? props.__title.slice(0, 200) : null;
    const language = typeof props.__language === 'string' ? props.__language.slice(0, 16) : null;
    const referrer = classifyReferrer(props.__referrer as string | undefined, page?.origin);
    for (const key of RESERVED) delete props[key];

    let device: string | null = null;
    let session: any;
    if (server) {
      // Evento de servidor entra na sessão aberta do perfil, se existir; não cria sessão.
      session = db.prepare('SELECT * FROM sessions WHERE project_id=? AND profile_id=? AND ended_at>=? ORDER BY ended_at DESC LIMIT 1')
        .get(project, explicit, now - SESSION_TIMEOUT);
    } else {
      device = resolveDevice(project, ctx, now).device;
      session = db.prepare('SELECT * FROM sessions WHERE project_id=? AND device_id=? AND ended_at>=? ORDER BY ended_at DESC LIMIT 1')
        .get(project, device, now - SESSION_TIMEOUT);
    }
    const profile = explicit ?? session?.profile_id ?? device!;
    const pageview = payload.name === 'page_view';
    // Evento sem URL herda a página atual da sessão, para manter o contexto da jornada.
    const path = page?.path ?? (pageview ? null : session?.exit_path ?? null);

    if (!session && !server) {
      const agent = parseAgent(ctx.agent);
      session = { id: randomUUID() };
      db.prepare(`INSERT INTO sessions(id,project_id,device_id,profile_id,started_at,ended_at,entry_path,exit_path,referrer,referrer_name,referrer_type,
        utm_source,utm_medium,utm_campaign,device,os,browser,language) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(session.id, project, device, profile, now, now, page?.path ?? null, page?.path ?? null, referrer?.url ?? null,
          referrer?.name ?? page?.utm_source ?? 'Direto', referrer?.type ?? (page?.utm_source ? 'campanha' : 'direto'),
          page?.utm_source ?? null, page?.utm_medium ?? null, page?.utm_campaign ?? null, agent.device, agent.os, agent.browser, language);
    }
    if (session) {
      db.prepare(`UPDATE sessions SET ended_at=max(ended_at,?), events=events+1, pageviews=pageviews+?, profile_id=?,
        exit_path=CASE WHEN ? THEN coalesce(?,exit_path) ELSE exit_path END, entry_path=coalesce(entry_path,?) WHERE id=?`)
        .run(now, Number(pageview), profile, Number(pageview), page?.path ?? null, page?.path ?? null, session.id);
    }
    touchProfile(project, profile, profile !== device, now);
    const id = randomUUID();
    db.prepare('INSERT INTO events(id,project_id,name,device_id,profile_id,session_id,created_at,origin,path,title,properties) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, project, payload.name, device, profile, session?.id ?? null, now, page?.origin ?? null, path, title, JSON.stringify(props));
    return { id, sessionId: session?.id ?? null };
  }

  function text(value: unknown, max: number, field: string) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > max) throw new InvalidPayload(field + ' inválido');
    return value.trim();
  }

  function identify(found: Client, payload: any, ctx: Context) {
    const now = ctx.now ?? Date.now();
    const project = found.project_id;
    const id = profileId(payload?.profileId, true)!;
    const firstName = text(payload.firstName, 100, 'firstName');
    const lastName = text(payload.lastName, 100, 'lastName');
    const email = text(payload.email, 254, 'email');
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new InvalidPayload('email inválido');
    const props = properties(payload.properties);
    db.prepare(`INSERT INTO profiles(project_id,id,identified,first_name,last_name,email,properties,first_seen,last_seen) VALUES(?,?,1,?,?,?,?,?,?)
      ON CONFLICT(project_id,id) DO UPDATE SET identified=1, first_name=coalesce(excluded.first_name,first_name),
      last_name=coalesce(excluded.last_name,last_name), email=coalesce(excluded.email,email),
      properties=json_patch(properties,excluded.properties), last_seen=max(last_seen,excluded.last_seen)`)
      .run(project, id, firstName, lastName, email, JSON.stringify(props), now, now);
    if (found.secret_hash || isBot(ctx.agent)) return { profileId: id };
    // Une a navegação anônima deste dispositivo ao perfil identificado.
    const { all } = resolveDevice(project, ctx, now);
    for (const device of all) {
      const anonymous = db.prepare('SELECT first_seen FROM profiles WHERE project_id=? AND id=? AND identified=0').get(project, device) as any;
      db.prepare('UPDATE events SET profile_id=? WHERE project_id=? AND device_id=? AND profile_id=?').run(id, project, device, device);
      db.prepare('UPDATE sessions SET profile_id=? WHERE project_id=? AND device_id=? AND profile_id=?').run(id, project, device, device);
      if (anonymous) {
        db.prepare('UPDATE profiles SET first_seen=min(first_seen,?) WHERE project_id=? AND id=?').run(anonymous.first_seen, project, id);
        db.prepare('DELETE FROM profiles WHERE project_id=? AND id=? AND identified=0').run(project, device);
      }
    }
    return { profileId: id };
  }

  function ingest(found: Client, message: any, ctx: Context) {
    if (!message || typeof message !== 'object') throw new InvalidPayload('mensagem inválida');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = message.type === 'track' ? track(found, message.payload, ctx)
        : message.type === 'identify' ? identify(found, message.payload, ctx)
        : (() => { throw new InvalidPayload('type deve ser track ou identify'); })();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // Exclusão a pedido do titular (LGPD): remove perfil, eventos e sessões.
  function deleteProfile(project: string, id: string) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const events = db.prepare('DELETE FROM events WHERE project_id=? AND profile_id=?').run(project, id).changes;
      db.prepare('DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE project_id=? AND profile_id=?)').run(project, id);
      const sessions = db.prepare('DELETE FROM sessions WHERE project_id=? AND profile_id=?').run(project, id).changes;
      const profiles = db.prepare('DELETE FROM profiles WHERE project_id=? AND id=?').run(project, id).changes;
      db.exec('COMMIT');
      return { events, sessions, profiles };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return { db, createProject, createClient, client, authorize, ingest, deleteProfile, close: () => db.close() };
}

export type Store = ReturnType<typeof openStore>;
