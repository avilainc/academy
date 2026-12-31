import { createHmac, timingSafeEqual } from 'node:crypto';

export async function readRequestBody(req, limit) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('size');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function fail(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function signatureParts(value) {
  return Object.fromEntries(String(value ?? '').split(',').map(part => {
    const [key, ...rest] = part.trim().split('=');
    return [key, rest.join('=')];
  }).filter(([key, value]) => key && value));
}

export async function mercadoPagoWebhook(req, limit = 1024 * 1024) {
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  if (!secret) throw fail('Webhook do Mercado Pago não configurado com assinatura.', 503);

  const signature = signatureParts(req.headers['x-signature']);
  const requestId = String(req.headers['x-request-id'] ?? '');
  const requestUrl = new URL(req.url ?? '/', 'http://localhost');
  const dataId = String(requestUrl.searchParams.get('data.id') ?? '').toLowerCase();
  const timestamp = String(signature.ts ?? '');
  const version = String(signature.v1 ?? '').toLowerCase();
  if (!requestId || !dataId || !timestamp || !version) throw fail('Assinatura do Mercado Pago incompleta.', 401);

  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  const expected = createHmac('sha256', secret).update(manifest).digest('hex');
  const suppliedBuffer = Buffer.from(version, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    throw fail('Assinatura do Mercado Pago inválida.', 401);
  }

  let payload;
  try { payload = JSON.parse((await readRequestBody(req, limit)).toString() || '{}'); }
  catch { throw fail('Payload do Mercado Pago inválido.', 400); }
  const externalId = String(payload?.data?.id ?? dataId ?? '').trim();
  const eventType = String(payload?.action ?? payload?.type ?? 'unknown').trim();
  if (!externalId || !eventType) throw fail('Evento do Mercado Pago inválido.', 400);
  return { provider: 'mercadopago', externalId, eventType, payload };
}
