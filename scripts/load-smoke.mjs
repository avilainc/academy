const target = (process.env.LOAD_TARGET ?? 'http://127.0.0.1:3015').replace(/\/$/, '');
const concurrency = Math.max(1, Number(process.env.LOAD_CONCURRENCY ?? 4));
const requests = Math.max(1, Number(process.env.LOAD_REQUESTS ?? 40));
const paths = (process.env.LOAD_PATHS ?? '/,/healthz').split(',').map(path => path.trim()).filter(Boolean);
const headers = {};
if (process.env.LOAD_COOKIE) headers.cookie = process.env.LOAD_COOKIE;
if (process.env.LOAD_AUTHORIZATION) headers.authorization = process.env.LOAD_AUTHORIZATION;
const samples = [];
let failures = 0;
let next = 0;

async function worker() {
  while (true) {
    const index = next++;
    if (index >= requests) return;
    const path = paths[index % paths.length];
    const started = performance.now();
    try {
      const response = await fetch(target + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
      samples.push(performance.now() - started);
      if (response.status < 200 || response.status >= 400) failures++;
      await response.arrayBuffer();
    } catch {
      samples.push(performance.now() - started);
      failures++;
    }
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, requests) }, worker));
samples.sort((a, b) => a - b);
const percentile = fraction => samples[Math.min(samples.length - 1, Math.floor(samples.length * fraction))] ?? 0;
const result = {
  target,
  requests,
  concurrency: Math.min(concurrency, requests),
  failures,
  p50Ms: Math.round(percentile(0.50)),
  p95Ms: Math.round(percentile(0.95)),
  maxMs: Math.round(samples.at(-1) ?? 0)
};
console.log(JSON.stringify(result));
if (failures) process.exitCode = 1;
