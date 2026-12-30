import { PostgresDatabase } from '../persistence/postgres.ts';
import { FileObjects, R2Objects } from '../persistence/objects.ts';

const tenant = process.env.TENANT;
if (!tenant || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(tenant)) throw new Error('Defina TENANT com a academia alvo.');
if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL.');
const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
const objects = process.env.R2_ENDPOINT
  ? new R2Objects({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET, accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY })
  : new FileObjects(process.env.OBJECTS_DIRECTORY ?? './data/objects');
try {
  const referenced = new Set(await database.transaction(tenant, connection => connection.query(`
    SELECT object_key FROM media_parts WHERE tenant=$1
    UNION
    SELECT object_key FROM attachments WHERE tenant=$1`, [tenant]).then(result => result.rows.map(row => row.object_key))));
  const keys = await objects.list(`${tenant}/`);
  const orphans = keys.filter(key => !referenced.has(key));
  const cleanup = process.env.CLEANUP_ORPHANS === '1';
  if (cleanup) for (const key of orphans) await objects.delete(key);
  console.log(JSON.stringify({ tenant, referenced: referenced.size, scanned: keys.length, orphans, deleted: cleanup ? orphans.length : 0, dryRun: !cleanup }, null, 2));
} finally {
  if (objects.close) objects.close();
  await database.close();
}
