import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const hostnamePattern = /^[a-z0-9][a-z0-9.-]{0,251}$/;

function registryPath() {
  return process.env.ACADEMY_DOMAIN_REGISTRY ?? resolve(process.env.DATA_DIRECTORY ?? 'data', 'custom-domains.json');
}

export function updateDomainRegistry(hostnames: string[]) {
  const domains = [...new Set(hostnames.map(value => String(value).trim().toLowerCase()))]
    .filter(value => hostnamePattern.test(value) && !value.includes('..') && !value.endsWith('.') && value !== 'academy.avilaops.com')
    .sort();
  const target = registryPath();
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify({ domains, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o640 });
  renameSync(temporary, target);
  return domains;
}

export function readDomainRegistry() {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(), 'utf8'));
    return Array.isArray(parsed.domains) ? parsed.domains.filter(value => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

export function addDomainToRegistry(hostname: string) {
  return updateDomainRegistry([...readDomainRegistry(), hostname]);
}

export function removeDomainFromRegistry(hostname: string) {
  const target = String(hostname).trim().toLowerCase();
  return updateDomainRegistry(readDomainRegistry().filter(value => value !== target));
}
