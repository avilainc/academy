import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const registry = process.env.ACADEMY_DOMAIN_REGISTRY ?? resolve(process.env.DATA_DIRECTORY ?? '/opt/avila-academy/data', 'custom-domains.json');
const output = process.env.ACADEMY_CADDY_DOMAINS_FILE ?? '/etc/caddy/sites/academy-custom-domains.caddy';
const raw = await readFile(registry, 'utf8').catch(() => '{"domains":[]}');
const parsed = JSON.parse(raw);
const domains = [...new Set(Array.isArray(parsed.domains) ? parsed.domains : [])]
  .filter(value => typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{0,251}$/.test(value) && !value.includes('..') && !value.endsWith('.') && value !== 'academy.avilaops.com')
  .sort();
const content = domains.map(hostname => `${hostname} {\n    encode zstd gzip\n    reverse_proxy 127.0.0.1:3015\n}\n`).join('\n');
await mkdir(dirname(output), { recursive: true });
const existing = await readFile(output, 'utf8').catch(() => '');
if (existing !== content) {
  const temporary = `${output}.tmp-${process.pid}`;
  await writeFile(temporary, content, { mode: 0o640 });
  await rename(temporary, output);
  try {
    await exec('/usr/bin/caddy', ['validate', '--config', '/etc/caddy/Caddyfile']);
  } catch (error) {
    const rollback = `${output}.rollback-${process.pid}`;
    if (existing) {
      await writeFile(rollback, existing, { mode: 0o640 });
      await rename(rollback, output);
    } else {
      await unlink(output).catch(() => {});
    }
    throw error;
  }
  await exec('/usr/bin/systemctl', ['reload', 'caddy']);
}
console.log(JSON.stringify({ registry, output, domains, changed: existing !== content }));
