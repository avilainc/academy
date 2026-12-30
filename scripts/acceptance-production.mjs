import { readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL não configurada; carregue o ambiente privado antes do aceite de produção.');
  process.exitCode = 2;
} else {
  const postgresTests = (await readdir(new URL('../test/postgres/', import.meta.url)))
    .filter(file => file.endsWith('.test.ts'))
    .sort()
    .map(file => fileURLToPath(new URL(`../test/postgres/${file}`, import.meta.url)));

  const commands = [
    ['aceite público', [fileURLToPath(new URL('./acceptance-public.mjs', import.meta.url))]],
    ['contrato PostgreSQL', ['--test', ...postgresTests]]
  ];

  const run = (label, args) => new Promise(resolve => {
    console.log(`\n== ${label} ==`);
    const child = spawn(process.execPath, args, { stdio: 'inherit', env: process.env });
    child.on('error', error => {
      console.error(`${label}: ${error.message}`);
      resolve(1);
    });
    child.on('exit', code => resolve(code ?? 1));
  });

  for (const [label, args] of commands) {
    const code = await run(label, args);
    if (code !== 0) {
      console.error(`\nAceite interrompido em: ${label}`);
      process.exitCode = code;
      break;
    }
  }
}
