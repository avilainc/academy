import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const directory = resolve(process.argv[2] ?? process.env.BACKUP_DIRECTORY ?? './backups');
const entries = await (await import('node:fs/promises')).readdir(directory, { withFileTypes: true });
const candidates = entries.filter(entry => entry.isDirectory()).sort((a,b) => b.name.localeCompare(a.name));
if (!candidates.length) throw new Error(`Nenhum backup encontrado em ${directory}`);
const backup = join(directory, candidates[0].name);
const manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));
for (const entry of manifest.files) {
  const path = join(backup, entry.path);
  const data = await readFile(path);
  const actual = createHash('sha256').update(data).digest('hex');
  if (data.length !== entry.bytes || actual !== entry.sha256) throw new Error(`Integridade inválida: ${entry.path}`);
}
console.log(`Backup íntegro: ${backup} (${manifest.files.length} arquivos)`);
