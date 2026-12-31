import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseDomain } from '../operations.ts';

const domain = { hostname: 'cursos.example.test', verification_token: 'abc', verified_at: null, provider: '' };
const dns = records => ({
  resolveTxt: async () => records.txt ?? [],
  resolveCname: async () => records.cname ?? [],
  resolve4: async host => records.a?.[host] ?? []
});

test('diagnóstico aponta o que falta e só testa HTTPS de quem aponta para a plataforma', async () => {
  let probed = 0;
  const probe = async () => { probed++; return 200; };
  const missing = await diagnoseDomain(domain, { dns: dns({ a: { 'cursos.example.test': ['10.0.0.9'], 'academy.avilaops.com': ['10.0.0.1'] } }), probe, target: 'academy.avilaops.com' });
  assert.equal(missing.checks.ownership.ok, false);
  assert.equal(missing.checks.dns.ok, false);
  assert.equal(probed, 0);

  const ready = await diagnoseDomain(domain, { dns: dns({ txt: [['abc']], cname: ['academy.avilaops.com.'] }), probe, target: 'academy.avilaops.com' });
  assert.deepEqual([ready.checks.ownership.ok, ready.checks.dns.ok, ready.checks.https.ok], [true, true, true]);
  assert.equal(probed, 1);
});
