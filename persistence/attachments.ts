import { randomUUID } from 'node:crypto';
import { sha256 } from './objects.ts';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const allowedMime = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'application/zip']);

function validateName(name) {
  if (typeof name !== 'string' || !name.length || name.length > 180 || /[\x00-\x1f\x7f/\\]/.test(name)) {
    throw new Error('Nome de material inválido.');
  }
}

function validateData(name, mime, data) {
  validateName(name);
  if (!allowedMime.has(mime) || !Buffer.isBuffer(data) || !data.length || data.length > 25 * 1024 * 1024) {
    throw new Error('Material inválido ou acima do limite.');
  }
}

export class PostgresAttachments {
  private database;
  private objects;

  constructor(database, objects) {
    this.database = database;
    this.objects = objects;
  }

  async list(tenant, lessonId) {
    return this.database.transaction(tenant, async connection =>
      (await connection.query(`SELECT id,name,mime,bytes,digest
        FROM attachments WHERE tenant=$1 AND lesson_id=$2 ORDER BY name,id`, [tenant, lessonId])).rows
    );
  }

  async put(tenant, lessonId, data, { id = randomUUID(), name, mime }) {
    if (!uuid.test(id)) throw new Error('Identificador de material inválido.');
    validateData(name, mime, data);
    const digest = sha256(data);
    return this.database.transaction(tenant, async connection => {
      const existing = (await connection.query(
        'SELECT id,lesson_id,name,mime,bytes,digest FROM attachments WHERE tenant=$1 AND id=$2', [tenant, id]
      )).rows[0];
      if (existing) {
        if (existing.lesson_id !== lessonId || existing.name !== name || existing.mime !== mime ||
          Number(existing.bytes) !== data.length || existing.digest !== digest) {
          throw new Error('Identificador de material em conflito.');
        }
        return { id, created: false };
      }
      const lesson = await connection.query('SELECT id FROM lessons WHERE tenant=$1 AND id=$2', [tenant, lessonId]);
      if (!lesson.rowCount) return null;
      const key = `${tenant}/attachments/${id}-${digest}`;
      await this.objects.put(key, data, digest);
      await connection.query(`INSERT INTO attachments
        (id,tenant,lesson_id,name,mime,bytes,digest,object_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, tenant, lessonId, name, mime, data.length, digest, key]);
      return { id, created: true };
    });
  }

  async get(tenant, lessonId, id) {
    if (!uuid.test(id)) return null;
    return this.database.transaction(tenant, async connection => {
      const row = (await connection.query(`SELECT id,name,mime,bytes,digest,object_key
        FROM attachments WHERE tenant=$1 AND id=$2 AND lesson_id=$3`, [tenant, id, lessonId])).rows[0];
      if (!row) return null;
      const data = await this.objects.get(row.object_key);
      if (data.length !== Number(row.bytes) || sha256(data) !== row.digest) throw new Error('Integridade do material inválida.');
      return { ...row, bytes: Number(row.bytes), data };
    });
  }

  async delete(tenant, lessonId, id) {
    if (!uuid.test(id)) return false;
    const objectKey = await this.database.transaction(tenant, async connection => {
      const row = (await connection.query(
        'DELETE FROM attachments WHERE tenant=$1 AND id=$2 AND lesson_id=$3 RETURNING object_key', [tenant, id, lessonId]
      )).rows[0];
      return row?.object_key ?? null;
    });
    if (!objectKey) return false;
    await this.objects.delete(objectKey);
    return true;
  }
}
