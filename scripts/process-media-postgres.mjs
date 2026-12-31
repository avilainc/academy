import { PostgresDatabase } from '../persistence/postgres.ts';
import { FileObjects, R2Objects } from '../persistence/objects.ts';
import { PostgresRecordings } from '../persistence/recordings.ts';
const tenants=[...(process.env.MEDIA_TENANTS??process.env.MEDIA_TENANT??'').split(',')].map(value=>value.trim()).filter(Boolean);
if(!tenants.length)throw Error('Configure MEDIA_TENANTS ou MEDIA_TENANT para o worker PostgreSQL.');
const database=new PostgresDatabase(process.env.DATABASE_URL);
const objects=process.env.R2_ENDPOINT?new R2Objects({endpoint:process.env.R2_ENDPOINT,bucket:process.env.R2_BUCKET,accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}):new FileObjects(process.env.OBJECTS_DIRECTORY??'./data/objects');
const recordings=new PostgresRecordings(database,objects);
try {
  const results=[];
  let failed=false;
  for (const tenant of tenants) {
    try { results.push({ tenant, result: await recordings.processPending(tenant,process.env.MEDIA_TRANSCODE==='true') }); }
    catch (error) { failed=true; results.push({ tenant, error: String(error?.message??error) }); }
  }
  console.log(JSON.stringify({ tenants: results }));
  if (failed) process.exitCode=1;
} finally { await database.close(); }
