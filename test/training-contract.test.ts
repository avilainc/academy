import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('contrato PostgreSQL de treinamentos usa os mesmos status do HTTP', async () => {
  const sql = await readFile(new URL('../migrations/postgres/002-training-commercial.sql', import.meta.url), 'utf8');
  assert.match(sql, /status IN \('scheduled','live','finished','cancelled'\)/g);
  assert.doesNotMatch(sql, /status IN \('scheduled','active','finished','cancelled'\)/);
});
