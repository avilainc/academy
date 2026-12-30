import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { Pool } from 'pg';
import { spawnSync } from 'node:child_process';

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok, detail });
const major = Number(process.versions.node.split('.')[0]);
add('node', major >= 24, `Node ${process.versions.node}`);
add('sqlite', typeof process.versions.node === 'string', 'node:sqlite disponível nesta versão do Node');

const dataDirectory = process.env.DATA_DIRECTORY ?? './data';
const postgres = process.env.ACADEMY_STORAGE === 'postgres';
if (!postgres) {
  try { await access(`${dataDirectory}/academy.sqlite`, constants.R_OK); add('sqlite-data', true, `${dataDirectory}/academy.sqlite`); }
  catch { add('sqlite-data', false, `Arquivo ausente: ${dataDirectory}/academy.sqlite`); }
}
if (postgres) {
  if (!process.env.DATABASE_URL) add('postgres-url', false, 'DATABASE_URL é obrigatório no modo PostgreSQL');
  else {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const result = await pool.query(`SELECT current_user, to_regclass('academy.schema_migrations') AS migrations`);
      add('postgres', true, `${result.rows[0].current_user}; schema=${result.rows[0].migrations ?? 'ausente'}`);
    } catch (error) { add('postgres', false, error.message); }
    await pool.end();
  }
  const r2 = ['R2_ENDPOINT','R2_BUCKET','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY'];
  const present = r2.filter(name => process.env[name]);
  add('objects', present.length === 0 || present.length === r2.length,
    present.length === 0 ? 'adapter local de arquivos' : present.length === r2.length ? 'R2 configurado' : 'configuração R2 incompleta');
}

const oidc = ['OIDC_CLIENT_ID','OIDC_CLIENT_SECRET','PUBLIC_ORIGIN'];
const oidcPresent = oidc.filter(name => process.env[name]);
add('oidc', oidcPresent.length === 0 || oidcPresent.length === oidc.length,
  oidcPresent.length === 0 ? 'login OIDC desativado para desenvolvimento local' : oidcPresent.length === oidc.length ? 'OIDC configurado' : 'configuração OIDC incompleta');
if (oidcPresent.length === oidc.length) {
  let originOk = false;
  try { const origin = new URL(process.env.PUBLIC_ORIGIN); originOk = Boolean(origin.protocol === 'http:' || origin.protocol === 'https:') && (origin.pathname === '' || origin.pathname === '/'); } catch {}
  add('oidc-origin', originOk, originOk ? 'PUBLIC_ORIGIN válido; callback esperado em /auth/callback' : 'PUBLIC_ORIGIN inválido');
  for (const [name, value] of [['ACADEMY_PRODUCERS', process.env.ACADEMY_PRODUCERS], ['ACADEMY_ADMINS', process.env.ACADEMY_ADMINS]]) {
    if (!value && name === 'ACADEMY_ADMINS') continue;
    let mappingOk = false;
    try { const parsed = JSON.parse(value); mappingOk = parsed && typeof parsed === 'object' && !Array.isArray(parsed); } catch {}
    add(name.toLowerCase(), mappingOk, mappingOk ? 'mapeamento JSON válido' : 'mapeamento JSON ausente ou inválido');
  }
  try {
    const response = await fetch('https://auth.avilaops.com/oauth/jwks', { signal: AbortSignal.timeout(10000) });
    const payload = await response.json();
    const keys = Array.isArray(payload.keys) ? payload.keys : [];
    add('oidc-jwks', response.ok && keys.some(key => key.kty === 'RSA' && key.n && key.e), response.ok ? `${keys.length} chave(s) pública(s) disponível(is)` : `endpoint respondeu ${response.status}`);
  } catch (error) { add('oidc-jwks', false, `não foi possível consultar o JWKS • ${error.message}`); }
}
if (process.env.PAYMENTS_WEBHOOK_SECRET) add('payments-webhook', process.env.PAYMENTS_WEBHOOK_SECRET.length >= 16, 'segredo HMAC configurado');
if (process.env.N8N_PAYMENT_WEBHOOK_URL || process.env.N8N_WEBHOOK_TOKEN) add('n8n-payment', Boolean(process.env.N8N_PAYMENT_WEBHOOK_URL && process.env.N8N_WEBHOOK_TOKEN), 'URL e token do workflow de cobrança');
if (process.env.N8N_LIVE_ROOM_WEBHOOK_URL) add('n8n-live-room', Boolean(process.env.N8N_WEBHOOK_TOKEN), 'workflow de sala ao vivo usa o token compartilhado');
if (process.env.MEDIA_TRANSCODE === 'true') {
  const binary = process.env.FFMPEG_PATH || 'ffmpeg';
  const result = spawnSync(binary, ['-version'], { stdio: 'ignore' });
  add('ffmpeg', result.status === 0, result.status === 0 ? `${binary} disponível` : `${binary} não encontrado ou indisponível`);
}

for (const check of checks) console.log(`${check.ok ? 'OK' : 'FAIL'} ${check.name} • ${check.detail}`);
if (checks.some(check => !check.ok)) process.exitCode = 1;
