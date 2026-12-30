import test from 'node:test';
import assert from 'node:assert/strict';
import { searchOidcDirectory } from '../directory.ts';
import { sendTransactionalEmail } from '../email.ts';
import { provisionDomainThroughN8n } from '../n8n.ts';

test('integrações externas falham explicitamente sem credenciais', async t => {
  const old={directoryUrl:process.env.OIDC_DIRECTORY_URL,directoryToken:process.env.OIDC_DIRECTORY_TOKEN,emailUrl:process.env.EMAIL_PROVIDER_URL,emailToken:process.env.EMAIL_PROVIDER_TOKEN};
  t.after(()=>{for(const [key,value] of Object.entries({OIDC_DIRECTORY_URL:old.directoryUrl,OIDC_DIRECTORY_TOKEN:old.directoryToken,EMAIL_PROVIDER_URL:old.emailUrl,EMAIL_PROVIDER_TOKEN:old.emailToken}))if(value===undefined)delete process.env[key];else process.env[key]=value});
  delete process.env.OIDC_DIRECTORY_URL;delete process.env.OIDC_DIRECTORY_TOKEN;delete process.env.EMAIL_PROVIDER_URL;delete process.env.EMAIL_PROVIDER_TOKEN;
  await assert.rejects(searchOidcDirectory('al'),error=>error.statusCode===503);
  await assert.rejects(sendTransactionalEmail({to:'student@example.test',subject:'Teste',text:'Olá'}),error=>error.statusCode===503);
});

test('diretório OIDC normaliza resultados de usuários', async t => {
  const old={url:process.env.OIDC_DIRECTORY_URL,token:process.env.OIDC_DIRECTORY_TOKEN,fetch:global.fetch};
  t.after(()=>{
    global.fetch=old.fetch;
    for(const [key,value] of Object.entries({OIDC_DIRECTORY_URL:old.url,OIDC_DIRECTORY_TOKEN:old.token}))if(value===undefined)delete process.env[key];else process.env[key]=value;
  });
  process.env.OIDC_DIRECTORY_URL='https://auth.example.test/directory';
  process.env.OIDC_DIRECTORY_TOKEN='directory-secret';
  let request;
  global.fetch=async(input,options)=>{request={url:String(input),options};return Response.json({users:[{id:'sub-1',display_name:'Ana',email:'ana@example.test'},{sub:'sub-2',preferred_username:'Bruno'}]})};
  assert.deepEqual(await searchOidcDirectory('ana'),[
    {subject:'sub-1',name:'Ana',email:'ana@example.test'},
    {subject:'sub-2',name:'Bruno',email:''}
  ]);
  assert.equal(request.url,'https://auth.example.test/directory?q=ana&limit=25');
  assert.equal(request.options.headers.Authorization,'Bearer directory-secret');
});

test('provisionamento de domínio usa o webhook interno do n8n', async t => {
  const old={url:process.env.N8N_DOMAIN_WEBHOOK_URL,token:process.env.N8N_WEBHOOK_TOKEN,fetch:global.fetch};
  t.after(()=>{global.fetch=old.fetch;for(const [key,value] of Object.entries({N8N_DOMAIN_WEBHOOK_URL:old.url,N8N_WEBHOOK_TOKEN:old.token}))if(value===undefined)delete process.env[key];else process.env[key]=value});
  process.env.N8N_DOMAIN_WEBHOOK_URL='https://n8n.example.test/domain'; process.env.N8N_WEBHOOK_TOKEN='domain-token';
  let request; global.fetch=async(input,options)=>{request={url:String(input),options};return Response.json({ok:true,status:'provisioning'})};
  assert.deepEqual(await provisionDomainThroughN8n({tenant:'abraao',hostname:'cursos.example.test'}),{configured:true,ok:true,status:'provisioning'});
  assert.equal(request.options.headers['x-academy-internal-token'],'domain-token');
  assert.equal(JSON.parse(request.options.body).hostname,'cursos.example.test');
});
