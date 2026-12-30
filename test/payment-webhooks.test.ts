import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mercadoPagoWebhook } from '../payment-webhooks.ts';

function request({ secret = 'test-secret', dataId = '123456', requestId = 'req-1', timestamp = '1700000000', payload = { action: 'payment.updated', data: { id: '123456' } } } = {}) {
  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  const signature = createHmac('sha256', secret).update(manifest).digest('hex');
  return {
    url: `/api/webhooks/mercadopago?data.id=${dataId}`,
    headers: { 'x-signature': `ts=${timestamp},v1=${signature}`, 'x-request-id': requestId },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)); }
  };
}

test('valida assinatura oficial do webhook Mercado Pago e normaliza evento', async () => {
  const previous = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  process.env.MERCADOPAGO_WEBHOOK_SECRET = 'test-secret';
  try {
    const event = await mercadoPagoWebhook(request());
    assert.deepEqual(event, { provider: 'mercadopago', externalId: '123456', eventType: 'payment.updated', payload: { action: 'payment.updated', data: { id: '123456' } } });
  } finally {
    if (previous === undefined) delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    else process.env.MERCADOPAGO_WEBHOOK_SECRET = previous;
  }
});

test('rejeita assinatura Mercado Pago inválida e segredo ausente', async () => {
  const previous = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  process.env.MERCADOPAGO_WEBHOOK_SECRET = 'test-secret';
  try {
    const invalid = request();
    invalid.headers['x-signature'] = 'ts=1700000000,v1=invalid';
    await assert.rejects(() => mercadoPagoWebhook(invalid), error => error.statusCode === 401);
    delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    await assert.rejects(() => mercadoPagoWebhook(request()), error => error.statusCode === 503);
  } finally {
    if (previous === undefined) delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    else process.env.MERCADOPAGO_WEBHOOK_SECRET = previous;
  }
});
