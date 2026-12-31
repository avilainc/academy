const target = (process.env.ACCEPTANCE_TARGET ?? 'https://academy.avilaops.com').replace(/\/$/, '');
const requireExternal = process.env.REQUIRE_EXTERNAL_ACCEPTANCE === '1';
const checks = [
  { path: '/', status: 200 },
  { path: '/admin', status: 200 },
  { path: '/vendas', status: 200 },
  { path: '/aluno', status: 200 },
  { path: '/auth/login', status: 302 },
  { path: '/healthz', status: 200 }
];
const results = [];
for (const check of checks) {
  try {
    const response = await fetch(target + check.path, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    results.push({ path: check.path, status: response.status, expected: check.status, ok: response.status === check.status });
  } catch (error) {
    results.push({ path: check.path, status: null, expected: check.status, ok: false, error: String(error.message ?? error) });
  }
}
try {
  const response = await fetch(target + '/healthz', { signal: AbortSignal.timeout(15000) });
  const health = await response.json();
  const expected = ['ok','database','r2','oidc','emailProvider','mediaAsyncProcessing','mediaTranscode','n8nPayments','n8nLiveRoom'];
  if (requireExternal) expected.push('paymentWebhook', 'mercadopagoWebhook');
  const missing = expected.filter(key => health[key] !== true);
  results.push({ path: '/healthz flags', mode: requireExternal ? 'external' : 'technical', ok: response.ok && missing.length === 0, missing });
} catch (error) {
  results.push({ path: '/healthz flags', ok: false, error: String(error.message ?? error) });
}
const ok = results.every(result => result.ok);
console.log(JSON.stringify({ target, ok, checks: results }, null, 2));
if (!ok) process.exitCode = 1;
