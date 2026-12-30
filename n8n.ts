async function postN8n(endpoint, token, body, errorLabel = 'n8n', authorization = 'x-avila-webhook-token') {
  if (!endpoint) throw Object.assign(new Error('Endpoint n8n não configurado.'), { statusCode: 503 });
  if (!token) throw Object.assign(new Error('Token n8n não configurado.'), { statusCode: 503 });
  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/json', [authorization]: authorization === 'Authorization' ? `Bearer ${token}` : token },
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw Object.assign(new Error(result.erro || `${errorLabel} respondeu HTTP ${response.status}.`), { statusCode: 502 });
  return result;
}

export async function createPaymentThroughN8n(data) {
  const endpoint = process.env.N8N_PAYMENT_WEBHOOK_URL;
  if (!endpoint) throw Object.assign(new Error('N8N_PAYMENT_WEBHOOK_URL não configurada.'), { statusCode: 503 });
  if (!process.env.N8N_WEBHOOK_TOKEN) throw Object.assign(new Error('N8N_WEBHOOK_TOKEN não configurado.'), { statusCode: 503 });
  if (!data || typeof data.title !== 'string' || !data.title.trim() || !Number.isSafeInteger(data.centavos) || data.centavos < 100) {
    throw Object.assign(new Error('Cobrança inválida.'), { statusCode: 400 });
  }
  return postN8n(endpoint, process.env.N8N_WEBHOOK_TOKEN, {
      titulo: data.title.trim(), centavos: data.centavos,
      referencia: typeof data.reference === 'string' ? data.reference.trim() : '',
      email: typeof data.email === 'string' ? data.email.trim().toLowerCase() : ''
    }, 'n8n de cobrança');
}

export function provisionDomainThroughN8n({ tenant, hostname }) {
  const endpoint = process.env.N8N_DOMAIN_WEBHOOK_URL;
  if (!endpoint) return Promise.resolve({ configured: false, status: 'pending' });
  if (!process.env.N8N_WEBHOOK_TOKEN) throw Object.assign(new Error('N8N_WEBHOOK_TOKEN não configurado.'), { statusCode: 503 });
  return postN8n(endpoint, process.env.N8N_WEBHOOK_TOKEN, { tenant, hostname }, 'n8n de domínio', 'x-academy-internal-token')
    .then(result => ({ configured: true, ...result }));
}

async function liveKitRequestThroughN8n(data) {
  const endpoint = process.env.N8N_LIVE_ROOM_WEBHOOK_URL;
  if (!endpoint) throw Object.assign(new Error('N8N_LIVE_ROOM_WEBHOOK_URL não configurada.'), { statusCode: 503 });
  if (!process.env.N8N_WEBHOOK_TOKEN) throw Object.assign(new Error('N8N_WEBHOOK_TOKEN não configurado.'), { statusCode: 503 });
  if (!data || typeof data.operation !== 'string' || !['create-room','create-token'].includes(data.operation) || typeof data.title !== 'string' || !data.title.trim() || typeof data.sessionId !== 'string') {
    throw Object.assign(new Error('Sala ao vivo inválida.'), { statusCode: 400 });
  }
  const result = await postN8n(endpoint, process.env.N8N_WEBHOOK_TOKEN, { provedor: 'livekit', acao: data.operation, titulo: data.title.trim(), inicio: Number.isSafeInteger(data.startsAt) ? new Date(data.startsAt).toISOString() : null, fim: Number.isSafeInteger(data.endsAt) ? new Date(data.endsAt).toISOString() : null, referencia: data.reference ?? data.sessionId, sessaoId: data.sessionId, academia: data.tenant ?? '', participante: data.subject ?? '', papel: data.role ?? 'student' }, 'n8n de LiveKit');
  const roomValue = result && typeof result === 'object' && (result.room ?? result.roomName ?? result.url);
  const invalidRoom = data.operation === 'create-room' && (typeof roomValue !== 'string' || !roomValue.trim());
  if ((data.operation === 'create-token' && typeof result.token !== 'string') || invalidRoom) {
    throw Object.assign(new Error('n8n devolveu uma resposta LiveKit incompleta.'), { statusCode: 502 });
  }
  return result;
}

export function createLiveRoomThroughN8n(data) { return liveKitRequestThroughN8n({...data, operation:'create-room'}); }
export function createLiveKitTokenThroughN8n(data) { return liveKitRequestThroughN8n({...data, operation:'create-token'}); }
export function postTransactionalEmailThroughN8n({to, subject, text, html = ''}) {
  return postN8n(process.env.N8N_EMAIL_WEBHOOK_URL, process.env.N8N_EMAIL_WEBHOOK_TOKEN, {to, subject, text, html}, 'n8n de e-mail', 'Authorization');
}
