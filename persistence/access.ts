// Acesso comprado: o que um pagamento libera, suspende e revoga.
// Todas as funções rodam dentro de uma transação já aberta para a academia.
import { randomUUID } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAID = new Set(['payment', 'payment.approved']);
export const REFUNDED = new Set(['refund', 'refund.created']);
export const CANCELLED = new Set(['cancel', 'subscription.cancelled']);

const text = value => String(value ?? '').trim();
export const normalizeEmail = value => text(value).toLowerCase();

export function parseReference(value) {
  const [kind, id, ...rest] = text(value).split(':');
  return ['product', 'subscription'].includes(kind) && uuid.test(id ?? '') && !rest.length ? { kind, id } : null;
}

async function enroll(connection, tenant, grant) {
  if (!grant.subject || grant.status !== 'active') return;
  const inserted = (await connection.query(`INSERT INTO enrollments(id,tenant,course_id,subject) VALUES($1,$2,$3,$4)
    ON CONFLICT(tenant,course_id,subject) DO UPDATE SET active=true WHERE NOT enrollments.active RETURNING id`,
  [randomUUID(), tenant, grant.course_id, grant.subject])).rowCount;
  if (inserted) await connection.query('UPDATE access_grants SET owns_enrollment=true,updated_at=now() WHERE tenant=$1 AND id=$2', [tenant, grant.id]);
}

// Só desliga a matrícula que a própria compra criou; matrícula manual continua.
async function withdraw(connection, tenant, grant) {
  if (!grant.subject || !grant.owns_enrollment) return;
  const other = (await connection.query(`SELECT id FROM access_grants WHERE tenant=$1 AND course_id=$2 AND subject=$3
    AND status='active' AND id<>$4 LIMIT 1`, [tenant, grant.course_id, grant.subject, grant.id])).rows[0];
  await connection.query('UPDATE access_grants SET owns_enrollment=false WHERE tenant=$1 AND id=$2', [tenant, grant.id]);
  if (other) { await connection.query('UPDATE access_grants SET owns_enrollment=true WHERE tenant=$1 AND id=$2', [tenant, other.id]); return; }
  await connection.query('UPDATE enrollments SET active=false WHERE tenant=$1 AND course_id=$2 AND subject=$3', [tenant, grant.course_id, grant.subject]);
}

// column vem apenas deste arquivo, nunca da requisição.
async function setStatus(connection, tenant, column, value, status, from) {
  const grants = (await connection.query(`SELECT * FROM access_grants WHERE tenant=$1 AND ${column}=$2 AND status = ANY($3) FOR UPDATE`,
    [tenant, value, from])).rows;
  for (const grant of grants) {
    await connection.query('UPDATE access_grants SET status=$1,updated_at=now() WHERE tenant=$2 AND id=$3', [status, tenant, grant.id]);
    if (status === 'active') await enroll(connection, tenant, { ...grant, status });
    else await withdraw(connection, tenant, grant);
  }
  return grants.length;
}

export const suspendSubscription = (connection, tenant, id) => setStatus(connection, tenant, 'subscription_id', id, 'suspended', ['active']);
export const restoreSubscription = (connection, tenant, id) => setStatus(connection, tenant, 'subscription_id', id, 'active', ['suspended']);
export const revokeSubscription = (connection, tenant, id) => setStatus(connection, tenant, 'subscription_id', id, 'revoked', ['active', 'suspended']);

export async function revokePayment(connection, tenant, reference) {
  const revoked = await setStatus(connection, tenant, 'reference', reference, 'revoked', ['active', 'suspended']);
  // Comissão já paga fica registrada; o acerto com o afiliado é manual.
  await connection.query(`UPDATE affiliate_commissions SET status='cancelled' WHERE tenant=$1 AND payment_reference=$2 AND status IN ('pending','approved')`, [tenant, reference]);
  return revoked;
}

async function addCommission(connection, tenant, event, amount, product) {
  const affiliateId = text(event.payload?.affiliate_id);
  if (!uuid.test(affiliateId) || !amount) return;
  const affiliate = (await connection.query("SELECT id,commission_bps FROM affiliates WHERE tenant=$1 AND id=$2 AND status='active'", [tenant, affiliateId])).rows[0];
  if (!affiliate) return;
  const rate = Number(product?.affiliate_commission_bps ?? affiliate.commission_bps);
  await connection.query(`INSERT INTO affiliate_commissions(id,tenant,affiliate_id,payment_reference,amount_cents,commission_cents,status,product_id,available_at)
    VALUES($1,$2,$3,$4,$5,$6,'pending',$7,now() + make_interval(days => $8::int)) ON CONFLICT(tenant,payment_reference) DO NOTHING`,
  [randomUUID(), tenant, affiliate.id, event.external_id, amount, Math.floor(amount * rate / 10000), product?.id ?? null, Number(product?.guarantee_days ?? 0)]);
}

async function renew(connection, tenant, id) {
  await connection.query(`UPDATE subscriptions SET status='active', next_charge=(GREATEST(COALESCE(next_charge,current_date),current_date)
    + CASE WHEN interval IN ('year','yearly','annual','anual') THEN interval '1 year'
      WHEN interval IN ('week','weekly','semana') THEN interval '7 days' ELSE interval '1 month' END)::date
    WHERE tenant=$1 AND id=$2`, [tenant, id]);
  await restoreSubscription(connection, tenant, id);
}

// Devolve '' quando aplicado, ou o motivo pelo qual o evento precisa de atenção.
export async function applyEvent(connection, tenant, event) {
  const payload = event.payload ?? {};
  const amount = Math.max(0, Math.round(Number(payload.amount_cents ?? payload.centavos ?? 0)) || 0);
  const reference = parseReference(payload.reference ?? payload.referencia ?? payload.external_reference);
  const email = normalizeEmail(payload.email ?? payload.customer_email);
  let subscription = null, product = null;
  if (reference?.kind === 'subscription') {
    subscription = (await connection.query('SELECT * FROM subscriptions WHERE tenant=$1 AND id=$2 FOR UPDATE', [tenant, reference.id])).rows[0];
    if (!subscription) return 'Assinatura não encontrada.';
  }
  const productId = reference?.kind === 'product' ? reference.id : subscription?.product_id;
  if (productId) {
    product = (await connection.query('SELECT * FROM products WHERE tenant=$1 AND id=$2', [tenant, productId])).rows[0];
    if (!product) return 'Produto não encontrado.';
  }

  if (CANCELLED.has(event.event_type) || REFUNDED.has(event.event_type)) {
    const original = text(payload.payment_reference ?? payload.original_reference);
    if (original) await revokePayment(connection, tenant, original);
    if (subscription) {
      await connection.query("UPDATE subscriptions SET status='cancelled' WHERE tenant=$1 AND id=$2", [tenant, subscription.id]);
      await revokeSubscription(connection, tenant, subscription.id);
    } else if (!original && product && email) {
      const grants = (await connection.query("SELECT reference FROM access_grants WHERE tenant=$1 AND product_id=$2 AND email=$3 AND status<>'revoked'", [tenant, product.id, email])).rows;
      for (const grant of grants) await revokePayment(connection, tenant, grant.reference);
    } else if (!original && reference) return 'Reembolso sem comprador nem pagamento de origem.';
    return '';
  }

  if (!PAID.has(event.event_type)) return '';
  const price = Number(subscription ? subscription.amount_cents : product?.price_cents ?? 0);
  if (reference && amount < price) return 'Valor pago menor que o preço.';
  if (product?.status === 'archived' && !subscription) return 'Produto arquivado.';
  if (product?.course_id && !email && !text(payload.subject)) return 'Pagamento sem e-mail do comprador.';

  if (!subscription && product?.billing_type === 'subscription' && email) {
    subscription = (await connection.query('SELECT * FROM subscriptions WHERE tenant=$1 AND product_id=$2 AND lower(customer)=$3 FOR UPDATE', [tenant, product.id, email])).rows[0]
      ?? (await connection.query(`INSERT INTO subscriptions(id,tenant,customer,title,amount_cents,product_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [randomUUID(), tenant, email, product.title, price, product.id])).rows[0];
  }
  if (subscription) await renew(connection, tenant, subscription.id);

  if (product?.course_id) {
    const current = subscription && (await connection.query('SELECT id FROM access_grants WHERE tenant=$1 AND subscription_id=$2 AND course_id=$3 LIMIT 1', [tenant, subscription.id, product.course_id])).rows[0];
    if (current) await restoreSubscription(connection, tenant, subscription.id);
    else {
      const known = text(payload.subject) || (email && (await connection.query("SELECT subject FROM access_grants WHERE tenant=$1 AND email=$2 AND subject<>'' ORDER BY created_at DESC LIMIT 1", [tenant, email])).rows[0]?.subject) || '';
      const grant = (await connection.query(`INSERT INTO access_grants(id,tenant,product_id,course_id,email,subject,subscription_id,reference)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(tenant,reference) DO NOTHING RETURNING *`,
      [randomUUID(), tenant, product.id, product.course_id, email, known, subscription?.id ?? null, event.external_id])).rows[0];
      if (grant) await enroll(connection, tenant, grant);
    }
  }
  await addCommission(connection, tenant, event, amount, product);
  return '';
}

// Compras feitas antes do primeiro login são vinculadas pelo e-mail verificado.
export async function claimGrants(connection, tenant, subject, email) {
  const value = normalizeEmail(email);
  if (!subject || !value) return 0;
  const grants = (await connection.query(`UPDATE access_grants SET subject=$1,updated_at=now()
    WHERE tenant=$2 AND email=$3 AND subject='' RETURNING *`, [subject, tenant, value])).rows;
  for (const grant of grants) await enroll(connection, tenant, grant);
  return grants.length;
}

export async function sweepOverdue(connection, tenant) {
  await connection.query("UPDATE subscriptions SET status='past_due' WHERE tenant=$1 AND status='active' AND next_charge < current_date", [tenant]);
  const expired = (await connection.query("SELECT id FROM subscriptions WHERE tenant=$1 AND status='past_due' AND next_charge + grace_days < current_date", [tenant])).rows;
  for (const row of expired) await suspendSubscription(connection, tenant, row.id);
}
