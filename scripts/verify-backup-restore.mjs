import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

const exec = promisify(execFile);
const manifest = JSON.parse(await readFile(process.argv[2] ?? '', 'utf8'));
const endpoint = new URL(process.env.R2_ENDPOINT);
const client = new S3Client({
  endpoint: endpoint.origin,
  region: 'auto',
  forcePathStyle: true,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }
});
const response = await client.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET, Key: manifest.key }));
const chunks = [];
for await (const chunk of response.Body) chunks.push(chunk);
client.destroy();
const dumpBytes = Buffer.concat(chunks);
const digest = createHash('sha256').update(dumpBytes).digest('hex');
if (dumpBytes.length !== manifest.bytes || digest !== manifest.sha256) throw Error('Backup externo inválido.');

const folder = await mkdtemp(resolve(tmpdir(), 'avila-backup-restore-'));
const dump = resolve(folder, 'academy.dump');
const database = 'academy_restore_verify_' + Math.random().toString(16).slice(2, 14);
const runPostgres = (command, args, options = {}) => exec(command, [...args], options);
await writeFile(dump, dumpBytes, { mode: 0o600 });
try {
  await exec('chown', ['postgres:postgres', folder, dump]);
  await runPostgres('runuser', ['-u', 'postgres', '--', 'createdb', database]);
  await runPostgres('runuser', ['-u', 'postgres', '--', process.env.PG_RESTORE_PATH ?? 'pg_restore',
    '--exit-on-error', '--no-owner', '--no-privileges', '--single-transaction', '--dbname=' + database, dump
  ], { maxBuffer: 10 * 1024 * 1024 });
  const { stdout } = await runPostgres('runuser', ['-u', 'postgres', '--', 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-d', database, '-c',
    'SELECT max(version) FROM academy.schema_migrations;'
  ]);
  const latestMigration = Number(stdout.trim());
  if (!Number.isInteger(latestMigration) || latestMigration < 1) throw Error('A restauração não contém migrações do schema.');
  console.log(JSON.stringify({ restored: true, database, key: manifest.key, latestMigration }));
} finally {
  await runPostgres('runuser', ['-u', 'postgres', '--', 'dropdb', '--if-exists', database]).catch(() => {});
  await rm(folder, { recursive: true, force: true });
}
