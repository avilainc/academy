import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const run = promisify(execFile);

test('backup local copia SQLite, objetos e valida o manifesto', async () => {
  const root = await mkdtemp(join(tmpdir(), 'academy-backup-test-'));
  const source = join(root, 'data');
  const objects = join(source, 'objects');
  const backups = join(root, 'backups');
  await mkdir(objects, { recursive: true });
  await writeFile(join(source, 'academy.sqlite'), Buffer.from('sqlite-fixture'));
  await writeFile(join(source, 'academy.sqlite-wal'), Buffer.from('wal-fixture'));
  await writeFile(join(objects, 'abraao', 'recording.bin'), Buffer.from('object-fixture')).catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(join(objects, 'abraao'), { recursive: true });
    await writeFile(join(objects, 'abraao', 'recording.bin'), Buffer.from('object-fixture'));
  });
  try {
    const env = { ...process.env, DATA_DIRECTORY: source, OBJECTS_DIRECTORY: objects, BACKUP_DIRECTORY: backups };
    const created = await run(process.execPath, ['scripts/backup-local.mjs'], { env });
    assert.match(created.stdout, /Backup local criado/);
    const verified = await run(process.execPath, ['scripts/verify-backup-local.mjs', backups], { env });
    assert.match(verified.stdout, /Backup íntegro/);
    const [backupName] = await readdir(backups);
    const entries = JSON.parse(await readFile(join(backups, backupName, 'manifest.json'), 'utf8'));
    assert.equal(entries.files.length, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
