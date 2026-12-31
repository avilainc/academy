import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../persistence/postgres.ts';
import { PostgresCommercial } from '../../persistence/commercial.ts';
import { claimGrants } from '../../persistence/access.ts';
import { collectAlerts } from '../../operations.ts';

test('pagamento libera o curso, reembolso e atraso retiram, afiliado recebe após a garantia', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const commercial = new PostgresCommercial(database);
  const tenant = `sales-${randomUUID().slice(0, 8)}`;
  const run = (sql, values = []) => database.transaction(tenant, async connection => (await connection.query(sql, values)).rows);
  t.after(async () => {
    for (const table of ['access_grants', 'payment_events', 'affiliate_commissions', 'affiliate_payouts', 'affiliates', 'commercial_audit', 'subscriptions', 'products', 'enrollments', 'courses', 'academies']) await run(`DELETE FROM ${table}`);
    await database.close();
  });
  await run('INSERT INTO academies(id,name) VALUES($1,$1)', [tenant]);
  const course = randomUUID();
  await run("INSERT INTO courses(id,tenant,title,created) VALUES($1,$2,'Curso',1)", [course, tenant]);
  const affiliate = (await commercial.module(tenant, 'affiliates', 'POST', null, { name: 'Ana', email: 'ana@example.test', commission_bps: 1000 }));
  const product = await commercial.module(tenant, 'products', 'POST', null, { type: 'curso_online', title: 'Curso', price_cents: 5000, course_id: course, affiliate_commission_bps: 2000, guarantee_days: 7 });
  const send = (eventType, payload, externalId = randomUUID()) => commercial.payment(tenant, { provider: 'test', externalId, eventType, payload });
  const active = async subject => (await run('SELECT active FROM enrollments WHERE subject=$1', [subject]))[0]?.active;
  const claim = (subject, email) => database.transaction(tenant, connection => claimGrants(connection, tenant, subject, email));
  const buy = { reference: `product:${product.id}`, email: 'Comprador@Example.test', amount_cents: 5000 };

  await send('payment.approved', { ...buy, amount_cents: 100 });
  assert.deepEqual(await commercial.processPayments(tenant), { processed: 0, ignored: 0, failed: 1 });

  const paid = `paid-${randomUUID()}`;
  await send('payment.approved', { ...buy, affiliate_id: affiliate.id }, paid);
  assert.deepEqual(await commercial.processPayments(tenant), { processed: 1, ignored: 0 });
  assert.equal(await claim('aluno-1', 'comprador@example.test'), 1);
  assert.equal(await active('aluno-1'), true);

  const [commission] = await commercial.commissions(tenant);
  assert.equal(Number(commission.commission_cents), 1000);
  await assert.rejects(() => commercial.transitionCommission(tenant, commission.id, 'approve'), /garantia/);

  await send('refund', { reference: buy.reference, payment_reference: paid });
  await commercial.processPayments(tenant);
  assert.equal(await active('aluno-1'), false);
  assert.equal((await commercial.commissions(tenant))[0].status, 'cancelled');

  // Matrícula dada à mão não é retirada por reembolso.
  await run("INSERT INTO enrollments(id,tenant,course_id,subject) VALUES($1,$2,$3,'manual')", [randomUUID(), tenant, course]);
  const manual = `paid-${randomUUID()}`;
  await send('payment', { ...buy, email: 'manual@example.test', subject: 'manual' }, manual);
  await send('refund', { payment_reference: manual });
  await commercial.processPayments(tenant);
  await commercial.processPayments(tenant);
  assert.equal(await active('manual'), true);

  // Assinatura: paga, atrasa além da carência, volta a pagar e cancela.
  const monthly = await commercial.module(tenant, 'products', 'POST', null, { type: 'curso_online', title: 'Plano', price_cents: 3000, billing_type: 'subscription', course_id: course });
  const fee = { reference: `product:${monthly.id}`, email: 'assinante@example.test', subject: 'aluno-2', amount_cents: 3000 };
  await send('payment', fee);
  await commercial.processPayments(tenant);
  const [subscription] = await run('SELECT * FROM subscriptions');
  assert.ok(subscription.next_charge > new Date());
  await run('UPDATE subscriptions SET next_charge=current_date - 30');
  await commercial.processPayments(tenant);
  assert.equal((await run('SELECT status FROM subscriptions'))[0].status, 'past_due');
  assert.equal(await active('aluno-2'), false);
  await send('payment', { ...fee, reference: `subscription:${subscription.id}` });
  await commercial.processPayments(tenant);
  assert.equal(await active('aluno-2'), true);
  await commercial.transition(tenant, 'subscriptions', subscription.id, 'cancel');
  assert.equal(await active('aluno-2'), false);

  // Pagamento ao afiliado fecha só o que está aprovado.
  await send('payment', { ...buy, email: 'outro@example.test', affiliate_id: affiliate.id });
  await commercial.processPayments(tenant);
  const pending = (await commercial.commissions(tenant)).find(row => row.status === 'pending');
  await run('UPDATE affiliate_commissions SET available_at=now() WHERE id=$1', [pending.id]);
  await commercial.transitionCommission(tenant, pending.id, 'approve');
  const payout = await commercial.payoutAffiliate(tenant, affiliate.id, 'pix-123');
  assert.equal(Number(payout.amount_cents), 1000);
  await assert.rejects(() => commercial.payoutAffiliate(tenant, affiliate.id, 'pix-124'), /comissões aprovadas/);
});

test('pendências operacionais listam o pagamento com falha e somem após reprocessar', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const commercial = new PostgresCommercial(database);
  const tenant = `alerts-${randomUUID().slice(0, 8)}`;
  const run = (sql, values = []) => database.transaction(tenant, async connection => (await connection.query(sql, values)).rows);
  t.after(async () => {
    for (const table of ['payment_events', 'academies']) await run(`DELETE FROM ${table}`);
    await database.close();
  });
  await run('INSERT INTO academies(id,name) VALUES($1,$1)', [tenant]);
  await commercial.payment(tenant, { provider: 'test', externalId: randomUUID(), eventType: 'payment', payload: { reference: `product:${randomUUID()}` } });
  await commercial.processPayments(tenant);
  const alerts = await database.transaction(tenant, connection => collectAlerts(connection, tenant));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].detail, 'Produto não encontrado.');
  assert.ok(await commercial.retryPayment(tenant, alerts[0].id));
  assert.deepEqual(await database.transaction(tenant, connection => collectAlerts(connection, tenant)), []);
});
