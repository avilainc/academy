// Diagnóstico de domínio e lista de pendências operacionais de uma academia.
import { resolve4, resolveCname, resolveTxt } from 'node:dns/promises';

const resolvers = { resolve4, resolveCname, resolveTxt };
const attempt = async (promise, fallback) => { try { return await promise; } catch { return fallback; } };
const probeHttps = async host => {
  const response = await fetch(`https://${host}/healthz`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  return response.status;
};

export function platformHost() {
  try { return new URL(process.env.PUBLIC_ORIGIN ?? '').hostname || 'academy.avilaops.com'; } catch { return 'academy.avilaops.com'; }
}

// domain é a linha já cadastrada da academia; nunca um nome livre vindo da requisição.
export async function diagnoseDomain(domain, { dns = resolvers, probe = probeHttps, target = platformHost() } = {}) {
  const host = domain.hostname;
  const [txt, cname, addresses, expected] = await Promise.all([
    attempt(dns.resolveTxt(`_avila-academy.${host}`), []), attempt(dns.resolveCname(host), []),
    attempt(dns.resolve4(host), []), attempt(dns.resolve4(target), [])
  ]);
  const ownership = txt.flat().includes(domain.verification_token);
  const pointing = cname.some(name => name.replace(/\.$/, '').toLowerCase() === target)
    || (addresses.length > 0 && addresses.every(address => expected.includes(address)));
  let https = { ok: false, detail: 'Só é testado depois que o DNS aponta para a plataforma.' };
  if (pointing) {
    try {
      const status = await probe(host);
      https = { ok: status === 200, detail: status === 200 ? 'Certificado e aplicação respondendo.' : `A aplicação respondeu HTTP ${status}.` };
    } catch { https = { ok: false, detail: 'Sem resposta HTTPS: certificado ainda não emitido ou DNS propagando.' }; }
  }
  return {
    hostname: host,
    checks: {
      ownership: { ok: ownership, detail: ownership ? 'Registro TXT confere.' : `Publique o TXT _avila-academy.${host} com o código de verificação.` },
      dns: { ok: pointing, detail: pointing ? 'DNS aponta para a plataforma.' : `Crie um CNAME de ${host} para ${target}.` },
      https,
      verified: { ok: Boolean(domain.verified_at), detail: domain.verified_at ? 'Domínio verificado.' : 'Use o botão Verificar.' }
    },
    provider: domain.provider ? { name: domain.provider, status: domain.provider_status, updated: domain.provider_updated } : null
  };
}

export async function collectAlerts(connection, tenant) {
  const rows = async sql => (await connection.query(sql, [tenant])).rows;
  return [
    ...(await rows("SELECT recording_id AS id,error AS detail FROM media_jobs WHERE tenant=$1 AND status='failed' LIMIT 100"))
      .map(row => ({ kind: 'media', id: row.id, title: 'Processamento de mídia falhou', detail: row.detail, retry: `/api/admin/media/jobs/${row.id}/retry` })),
    ...(await rows("SELECT id,external_id,error FROM payment_events WHERE tenant=$1 AND status='failed' ORDER BY created_at DESC LIMIT 100"))
      .map(row => ({ kind: 'payment', id: row.id, title: `Pagamento ${row.external_id} não aplicado`, detail: row.error, retry: `/api/admin/payments/${row.id}/retry` })),
    ...(await rows("SELECT id,event,recipient FROM notifications WHERE tenant=$1 AND (status='failed' OR (status='queued' AND attempts>=5)) ORDER BY created_at DESC LIMIT 100"))
      .map(row => ({ kind: 'notification', id: row.id, title: `E-mail não entregue (${row.event})`, detail: row.recipient, retry: `/api/admin/notifications/${row.id}/retry` })),
    ...(await rows("SELECT hostname,provider_status FROM domains WHERE tenant=$1 AND provider_status IN ('failed','blocked','deleted')"))
      .map(row => ({ kind: 'domain', id: row.hostname, title: `Domínio ${row.hostname} com problema`, detail: row.provider_status })),
    ...(await rows("SELECT id,customer,title FROM subscriptions WHERE tenant=$1 AND status='past_due' ORDER BY next_charge LIMIT 100"))
      .map(row => ({ kind: 'subscription', id: row.id, title: `Assinatura atrasada: ${row.title}`, detail: row.customer }))
  ];
}
