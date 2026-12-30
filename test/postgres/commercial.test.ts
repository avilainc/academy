import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../persistence/postgres.ts';
import { PostgresCommercial } from '../../persistence/commercial.ts';

test('operação comercial PostgreSQL controla limites, uso e pagamentos idempotentes', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const commercial = new PostgresCommercial(database);
  const tenant = `commercial-${randomUUID().slice(0, 8)}`;
  t.after(async () => {
    await database.transaction(tenant, async connection => {
      await connection.query('DELETE FROM payment_events');
      await connection.query('DELETE FROM affiliate_commissions');
      await connection.query('DELETE FROM affiliates');
      await connection.query('DELETE FROM commercial_audit');
      await connection.query('DELETE FROM usage_daily');
      await connection.query('DELETE FROM tenant_limits');
      await connection.query('DELETE FROM billing_settings');
      await connection.query('DELETE FROM academies');
    });
    await database.close();
  });
  await database.transaction(tenant, connection => connection.query('INSERT INTO academies(id,name) VALUES($1,$2)', [tenant, tenant]));
  const affiliateId = randomUUID();
  const commissionId = randomUUID();
  await database.transaction(tenant, async connection => {
    await connection.query('INSERT INTO affiliates(id,tenant,name,email,commission_bps) VALUES($1,$2,$3,$4,$5)', [affiliateId, tenant, 'Afiliado PG', 'affiliate@example.test', 1500]);
    await connection.query('INSERT INTO affiliate_commissions(id,tenant,affiliate_id,payment_reference,amount_cents,commission_cents) VALUES($1,$2,$3,$4,$5,$6)', [commissionId, tenant, affiliateId, `commission-${commissionId}`, 10000, 1500]);
  });
  assert.equal((await commercial.transitionCommission(tenant, commissionId, 'approve')).status, 'approved');
  assert.equal((await commercial.transitionCommission(tenant, commissionId, 'pay')).status, 'paid');
  await assert.rejects(() => commercial.transitionCommission(tenant, commissionId, 'pay'), /Transição de comissão inválida/);
  const saved = await commercial.setLimits(tenant, 123456);
  assert.equal(Number(saved.storage_bytes), 123456);
  assert.equal((await commercial.limits(tenant)).video_minutes, undefined);
  assert.equal((await commercial.billingSettings(tenant)).pix_minutes, 60);
  const billing = await commercial.setBillingSettings(tenant, { pixMinutes: 15, cardMinutes: 30, boletoDays: 3, supportPhone: '(11) 99999-0000' });
  assert.equal(billing.support_phone, '(11) 99999-0000');
  const usage = await commercial.usage(tenant);
  assert.equal(usage[0].storage_bytes, '0');
  const event = { provider: 'test', externalId: `payment-${randomUUID()}`, eventType: 'payment', payload: { amount: 10 } };
  const received = await commercial.payment(tenant, event);
  assert.equal(received.status, 'received');
  assert.equal((await commercial.payment(tenant, event)).duplicate, true);
  await commercial.payment(tenant, { provider: 'test', externalId: `unknown-${randomUUID()}`, eventType: 'other', payload: {} });
  assert.deepEqual(await commercial.processPayments(tenant), { processed: 1, ignored: 1 });
  const history = await commercial.history(tenant);
  assert.equal(history.length, 2);
  const approved = history.find(row => row.reference === event.externalId);
  assert.deepEqual(approved, {
    reference: event.externalId,
    type: 'payment',
    status: 'processed',
    created_at: approved.created_at,
    amount_cents: 0,
    customer: '',
    title: ''
  });
});
