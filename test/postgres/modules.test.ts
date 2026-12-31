import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../persistence/postgres.ts';
import { PostgresCommercial } from '../../persistence/commercial.ts';
import { PostgresTracks } from '../../persistence/tracks.ts';

test('módulos comerciais e trilhas PostgreSQL respeitam tenant e persistência', async t => {
  if(!process.env.DATABASE_URL){t.skip('DATABASE_URL não configurada para testes PostgreSQL.');return;}
  const database=new PostgresDatabase(process.env.DATABASE_URL,{maxConnections:2});const commercial=new PostgresCommercial(database);const tracks=new PostgresTracks(database);const tenant='modules-'+randomUUID().slice(0,8);const courseIds=[randomUUID(),randomUUID()];
  t.after(async()=>{await database.transaction(tenant,async c=>{for(const table of ['affiliate_commissions','commercial_audit','payment_events','refund_requests','subscriptions','contracts','products','leads','affiliates','track_courses','tracks','courses'])await c.query('DELETE FROM '+table+' WHERE tenant=$1',[tenant]);await c.query('DELETE FROM academies WHERE id=$1',[tenant])});await database.close()});
  await database.transaction(tenant,async c=>{await c.query('INSERT INTO academies(id,name) VALUES($1,$2)',[tenant,tenant]);for(const id of courseIds)await c.query('INSERT INTO courses(id,tenant,title,created) VALUES($1,$2,$3,$4)',[id,tenant,id,Date.now()])});
  const affiliate=await commercial.module(tenant,'affiliates','POST',undefined,{name:'Afiliado',email:'affiliate@example.test',commission_bps:1200});assert.equal(affiliate.email,'affiliate@example.test');
  const product=await commercial.module(tenant,'products','POST',undefined,{type:'evento',title:'Evento de lançamento',description:'Evento online',price_cents:4900,details:{event_date:'2027-01-10T19:00'}});assert.equal(product.type,'evento');assert.equal(Number(product.price_cents),4900);
  await assert.rejects(() => commercial.module(tenant,'leads','POST',undefined,{name:'',email:'invalid'}), /Preencha os campos obrigatórios/);
  const lead=await commercial.module(tenant,'leads','POST',undefined,{name:'Lead',email:'lead@example.test'});
  assert.equal((await commercial.module(tenant,'leads','PATCH',lead.id,{status:'qualified'})).status,'qualified');
  const contract=await commercial.module(tenant,'contracts','POST',undefined,{customer:'Cliente',title:'Contrato',amount_cents:1000});
  assert.equal(contract.status,'pending');
  const subscription=await commercial.module(tenant,'subscriptions','POST',undefined,{customer:'Cliente',title:'Plano',amount_cents:900});
  assert.equal((await commercial.transition(tenant,'subscriptions',subscription.id,'cancel')).status,'cancelled');
  const refund=await commercial.module(tenant,'refunds','POST',undefined,{customer:'Cliente',reference:'pay-1',reason:'Desistência',amount_cents:900});
  assert.equal((await commercial.transition(tenant,'refunds',refund.id,'approve')).status,'approved');
  assert.equal((await commercial.transition(tenant,'refunds',refund.id,'process')).status,'processed');
  await commercial.payment(tenant,{provider:'test',externalId:'payment-1',eventType:'payment.approved',payload:{amount_cents:2500,affiliate_id:affiliate.id}});
  assert.deepEqual(await commercial.processPayments(tenant),{processed:1,ignored:0});
  const commissions=await commercial.commissions(tenant);assert.equal(commissions.length,1);assert.equal(Number(commissions[0].commission_cents),300);
  assert.ok((await commercial.audit(tenant)).length>=6);
  assert.equal((await commercial.module(tenant,'contracts','GET',contract.id)).length,1);
  const track=await tracks.create(tenant,'Trilha');await tracks.setCourses(tenant,track.id,courseIds);assert.deepEqual((await tracks.courses(tenant,track.id)).map(row=>row.id),courseIds);
});
