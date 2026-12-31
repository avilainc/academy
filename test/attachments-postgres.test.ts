import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresAttachments } from '../persistence/attachments.ts';
import { FileObjects } from '../persistence/objects.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fakeDatabase() {
  const rows = new Map();
  return {
    rows,
    async transaction(_tenant, operation) {
      return operation({
        async query(sql, values = []) {
          if (sql.startsWith('SELECT id,lesson_id')) {
            const row = rows.get(values[1]);
            return { rows: row ? [row] : [] };
          }
          if (sql.startsWith('SELECT id,name,mime,bytes,digest')) {
            const row = rows.get(values[1]);
            return { rows: row ? [row] : [] };
          }
          if (sql.startsWith('SELECT id FROM lessons')) return { rowCount: 1, rows: [{ id: values[1] }] };
          if (sql.startsWith('DELETE FROM attachments')) {
            const row = rows.get(values[1]);
            if (!row || row.lesson_id !== values[2]) return { rows: [] };
            rows.delete(values[1]);
            return { rows: [{ object_key: row.object_key }] };
          }
          if (sql.startsWith('SELECT id,lesson_id,name,mime')) {
            const row = rows.get(values[0]);
            return { rows: row ? [row] : [] };
          }
          if (sql.startsWith('INSERT INTO attachments')) {
            rows.set(values[0], { id: values[0], tenant: values[1], lesson_id: values[2], name: values[3], mime: values[4], bytes: values[5], digest: values[6], object_key: values[7] });
            return { rows: [] };
          }
          if (sql.startsWith('SELECT id,name,mime,bytes,digest FROM attachments')) return { rows: [] };
          throw new Error('Consulta fake não prevista: ' + sql);
        }
      });
    }
  };
}

test('adapter PostgreSQL/R2 de anexos é idempotente, verifica bytes e remove após commit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'academy-attachments-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = fakeDatabase();
  const objects = new FileObjects(directory);
  const attachments = new PostgresAttachments(database, objects);
  const data = Buffer.from('material');
  const input = { id: '11111111-1111-1111-1111-111111111111', name: 'guia.txt', mime: 'text/plain' };
  assert.deepEqual(await attachments.put('abraao', 'lesson-1', data, input), { id: input.id, created: true });
  assert.deepEqual(await attachments.put('abraao', 'lesson-1', data, input), { id: input.id, created: false });
  const found = await attachments.get('abraao', 'lesson-1', input.id);
  assert.deepEqual(found.data, data);
  assert.equal(await attachments.delete('abraao', 'lesson-1', input.id), true);
  assert.equal(await attachments.get('abraao', 'lesson-1', input.id), null);
});
