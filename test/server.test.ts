import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { academyServer } from '../server.ts';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { catalog } from '../catalog.ts';

test('cada domínio recebe sua marca e domínios desconhecidos são recusados', async t => {
  const server = academyServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== 'string');
  for (const [host, status, name] of [
    ['abraao.localhost', 200, 'Academia do Abraão'],
    ['demo.localhost', 200, 'Academia de demonstração'],
    ['desconhecido.invalid', 421, null]
  ] as const) {
    const reply = await new Promise<{status?: number, text: string}>((resolve, reject) => {
      request({ host:'127.0.0.1', port:address.port, path:'/api/academy', headers:{Host:host} }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => text += chunk);
        res.on('end', () => resolve({status:res.statusCode, text}));
      }).on('error', reject).end();
    });
    assert.equal(reply.status, status);
    if (name) assert.equal(JSON.parse(reply.text).name, name);
  }
});

test('domínio personalizado verificado resolve a marca no servidor SQLite', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'academy-custom-domain-'));
  const seed = catalog(directory);
  seed.brand('abraao');
  seed.close();
  const database = new DatabaseSync(join(directory, 'academy.sqlite'));
  database.prepare('INSERT INTO academy_domains(hostname,tenant,verification_token,verified_at,created) VALUES(?,?,?,?,?)').run('cursos.example.test', 'abraao', 'local-token', Date.now(), Date.now());
  database.close();
  const server = academyServer({ directory }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const reply = await fetch(`http://127.0.0.1:${address.port}/api/academy`, { headers: { Host: 'cursos.example.test' } });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).name, 'Academia do Abraão');
});

test('biblioteca exige sessão e login sem configuração não libera acesso',async t=>{
  const server=academyServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const address=server.address();
  assert(address && typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  assert.equal((await fetch(base+'/api/recordings')).status,401);
  assert.equal((await fetch(base+'/auth/login',{redirect:'manual'})).status,503);
  assert.equal((await fetch(base+'/auth/callback?state=forjado&code=falso')).status,401);
});

test('assets aceitam parâmetros de cache sem perder o arquivo', async t => {
  const server = academyServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== 'string');
  const reply = await fetch(`http://127.0.0.1:${address.port}/style.css?cache=1`, { headers: { Host: 'demo.localhost' } });
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get('content-type') ?? '', /text\/css/);
});
