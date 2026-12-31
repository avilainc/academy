import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const sourceData = resolve(process.env.DATA_DIRECTORY ?? './data');
const sourceObjects = resolve(process.env.OBJECTS_DIRECTORY ?? join(sourceData, 'objects'));
const destination = resolve(process.env.BACKUP_DIRECTORY ?? './backups');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const target = join(destination, stamp);
await mkdir(target, { recursive: true });

const files = [];
async function copyFile(source, relative) {
  try { await stat(source); } catch { return; }
  const output = join(target, relative);
  await mkdir(dirname(output), { recursive: true });
  await cp(source, output, { force: true });
  const data = await readFile(source);
  files.push({ path: relative.replaceAll('\\', '/'), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
}

for (const suffix of ['', '-wal', '-shm']) await copyFile(join(sourceData, `academy.sqlite${suffix}`), `data/academy.sqlite${suffix}`);
async function walk(directory, prefix = 'objects') {
  let entries; try { entries = await (await import('node:fs/promises')).readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) { const source = join(directory, entry.name); const relative = `${prefix}/${entry.name}`; if (entry.isDirectory()) await walk(source, relative); else await copyFile(source, relative); }
}
await walk(sourceObjects);
await writeFile(join(target, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), sourceData, sourceObjects, files }, null, 2) + '\n', { flag: 'wx' });
console.log(`Backup local criado: ${target} (${files.length} arquivos)`);
