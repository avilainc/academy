import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../persistence/postgres.ts';

test('resolução PostgreSQL retorna somente domínio verificado', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const tenant = `domain-${randomUUID().slice(0, 8)}`;
  const hostname = `${tenant}.example.test`;
  t.after(async () => {
    await database.transaction(tenant, async connection => {
      await connection.query('DELETE FROM domains');
      await connection.query('DELETE FROM academies');
    });
    await database.close();
  });
  await database.transaction(tenant, connection => connection.query('INSERT INTO academies(id,name) VALUES($1,$2)', [tenant, 'Academia de domínio']));
  await database.transaction(tenant, connection => connection.query('INSERT INTO domains(hostname,tenant) VALUES($1,$2)', [hostname, tenant]));
  assert.equal(await database.resolveDomain(hostname), null);
  await database.transaction(tenant, connection => connection.query('UPDATE domains SET verified_at=now() WHERE tenant=$1', [tenant]));
  assert.deepEqual(await database.resolveDomain(hostname), { tenant, name: 'Academia de domínio', color: '#195f52' });
});
