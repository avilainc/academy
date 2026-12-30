import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {academyServer} from '../server.ts';

test('sessões OIDC assinadas distinguem produtor de aluno sem liberar APIs de administração',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'academy-auth-'));
  const server=academyServer({directory}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const health=await fetch(origin+'/healthz');
  assert.equal(health.status,200);
  assert.deepEqual((await health.json()).storage,'sqlite');
  const oldEnv={...process.env};
  process.env.PUBLIC_ORIGIN=origin;
  process.env.OIDC_CLIENT_ID='test-academy';
  process.env.OIDC_CLIENT_SECRET='test-secret';
  process.env.ACADEMY_PRODUCERS=JSON.stringify({abraao:['producer']});
  process.env.ACADEMY_ADMINS=JSON.stringify({abraao:['admin']});
  delete process.env.OIDC_DIRECTORY_URL;
  delete process.env.OIDC_DIRECTORY_TOKEN;
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',use:'sig'};
  const nativeFetch=global.fetch;
  let subject='producer';
  let nonce;
  global.fetch=async(input,options)=>{
    const url=String(input);
    if(url==='https://auth.avilaops.com/oauth/jwks')return Response.json({keys:[jwk]});
    if(url==='https://auth.avilaops.com/oauth/token'){
      assert.match(options.body.toString(),/code_verifier=/);
      assert.equal(options.headers.Authorization,'Basic '+Buffer.from('test-academy:test-secret').toString('base64'));
      const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key'})).toString('base64url');
      const claims=Buffer.from(JSON.stringify({iss:'https://auth.avilaops.com',sub:subject,aud:'test-academy',nonce,exp:Math.floor(Date.now()/1000)+600})).toString('base64url');
      const signature=sign('RSA-SHA256',Buffer.from(header+'.'+claims),privateKey).toString('base64url');
      return Response.json({id_token:header+'.'+claims+'.'+signature});
    }
    return nativeFetch(input,options);
  };
  t.after(async()=>{
    global.fetch=nativeFetch;
    for(const key of ['PUBLIC_ORIGIN','OIDC_CLIENT_ID','OIDC_CLIENT_SECRET','ACADEMY_PRODUCERS','ACADEMY_ADMINS','OIDC_DIRECTORY_URL','OIDC_DIRECTORY_TOKEN']){
      if(oldEnv[key]===undefined)delete process.env[key];else process.env[key]=oldEnv[key];
    }
    await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true});
  });
  async function login(who) {
    subject=who;
    const start=await fetch(origin+'/auth/login',{redirect:'manual'});
    assert.equal(start.status,302);
    const target=new URL(start.headers.get('location'));
    nonce=target.searchParams.get('nonce');
    assert.equal(target.searchParams.get('code_challenge_method'),'S256');
    const state=target.searchParams.get('state');
    const callback=await fetch(origin+'/auth/callback?code=test-code&state='+state,{
      redirect:'manual',headers:{Cookie:start.headers.get('set-cookie').split(';')[0]}
    });
    assert.equal(callback.status,302);
    assert.equal(callback.headers.get('location'),who==='admin'?'/admin':who==='producer'?'/professor':'/aluno');
    return callback.headers.get('set-cookie').split(';')[0];
  }
  const producer=await login('producer');
  const create=await fetch(origin+'/api/courses',{method:'POST',headers:{Cookie:producer,Origin:origin},body:JSON.stringify({title:'Curso protegido'})});
  assert.equal(create.status,201);
  const {id}=await create.json();
  const admin=await login('admin');
  const adminCreate=await fetch(origin+'/api/courses',{method:'POST',headers:{Cookie:admin,Origin:origin},body:JSON.stringify({title:'Curso administrativo'})});
  assert.equal(adminCreate.status,201);
  const limitsResponse=await fetch(origin+'/api/admin/limits',{headers:{Cookie:admin}});
  assert.equal(limitsResponse.status,200);
  const limitsBody=await limitsResponse.json();
  assert.ok(Object.hasOwn(limitsBody,'storage_bytes'));
  assert.equal(Object.hasOwn(limitsBody,'video_minutes'),false);
  const readiness=await fetch(origin+'/api/admin/readiness',{headers:{Cookie:admin}});
  assert.equal(readiness.status,200);
  const readinessBody=await readiness.json();
  assert.equal(typeof readinessBody.ready,'boolean');
  assert.equal(typeof readinessBody.checks.oidc,'boolean');
  const directorySearch=await fetch(origin+'/api/admin/students/search?q=aluno',{headers:{Cookie:admin}});
  assert.equal(directorySearch.status,503);
  assert.match((await directorySearch.json()).error,/Diretório OIDC não configurado/);
  const members=await fetch(origin+'/api/admin/members',{headers:{Cookie:admin}});
  assert.equal(members.status,200);
  const member=await fetch(origin+'/api/admin/members',{method:'POST',headers:{Cookie:admin,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({subject:'managed-producer',role:'producer'})});
  assert.equal(member.status,201);
  assert.equal((await member.json()).role,'producer');
  const history = '/api/admin/payments/history';
  assert.equal((await fetch(origin + history)).status, 401);
  const payment = await fetch(origin + '/api/webhooks/payments', {
    method: 'POST',
    headers: { Cookie: admin, Origin: origin },
    body: JSON.stringify({ provider: 'test', externalId: 'pedido-1', eventType: 'payment.approved', payload: { private: true } })
  });
  assert.equal(payment.status, 202);
  const historyResponse = await fetch(origin + history, { headers: { Cookie: admin } });
  assert.equal(historyResponse.status, 200);
  assert.equal(historyResponse.headers.get('cache-control'), 'no-store');
  const [entry, ...rest] = await historyResponse.json();
  assert.deepEqual(rest, []);
  assert.deepEqual(entry, {
    reference: 'pedido-1',
    type: 'payment.approved',
    status: 'received',
    created_at: entry.created_at,
    amount_cents: 0,
    customer: '',
    title: ''
  });
  assert.equal((await (await fetch(origin+'/api/academy')).json()).template,'grid');
  assert.equal((await (await fetch(origin+'/api/academy')).json()).theme,'dark');
  const template=await fetch(origin+'/api/admin/template',{method:'PATCH',headers:{Cookie:admin,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({template:'list'})});
  assert.equal(template.status,200);
  assert.equal((await (await fetch(origin+'/api/academy')).json()).template,'list');
  const templateAgain=await fetch(origin+'/api/academy',{headers:{Cookie:admin}});
  assert.equal((await templateAgain.json()).template,'list');
  assert.equal((await fetch(origin+'/api/admin/brand',{headers:{Cookie:admin}})).status,200);
  const brand=await fetch(origin+'/api/admin/brand',{method:'PATCH',headers:{Cookie:admin,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({name:'Academia Persistida',color:'#123abc',theme:'light',logoUrl:'/assets/logo.svg',faviconUrl:'https://cdn.example.test/favicon.ico',emailFromName:'Academia Persistida',emailReplyTo:'contato@example.test',emailFooter:'Mensagem institucional'})});
  assert.equal(brand.status,200);
  const publicBrand=await (await fetch(origin+'/api/academy')).json();
  assert.deepEqual(publicBrand.name,'Academia Persistida');
  assert.equal(publicBrand.color,'#123abc');
  assert.equal(publicBrand.theme,'light');
  assert.equal(publicBrand.logo_url,'/assets/logo.svg');
  assert.equal(publicBrand.email_reply_to,'contato@example.test');
  const logoData='data:image/png;base64,iVBORw0KGgo=';
  const uploadedLogo=await fetch(origin+'/api/admin/brand-assets',{method:'POST',headers:{Cookie:admin,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({type:'logo',dataUrl:logoData})});
  assert.equal(uploadedLogo.status,201);
  const uploadedBody=await uploadedLogo.json();
  assert.match(uploadedBody.url,/^\/api\/brand-assets\/logo\/[a-f0-9]{64}\.png$/);
  assert.equal((await fetch(origin+uploadedBody.url)).status,200);
  const student=await login('student');
  assert.equal((await fetch(origin + history, { headers: { Cookie: student } })).status, 403);
  for(const path of ['/api/courses','/api/recordings','/api/enrollments','/api/attachments/00000000-0000-0000-0000-000000000000']){
    assert.equal((await fetch(origin+path,{headers:{Cookie:student}})).status,403);
  }
  assert.equal((await fetch(origin+'/api/admin/limits',{headers:{Cookie:student}})).status,403);
  assert.deepEqual(await (await fetch(origin+'/api/student/courses',{headers:{Cookie:student}})).json(),[]);
  assert.equal((await fetch(origin+'/api/enrollments',{method:'POST',headers:{Cookie:producer,Origin:origin},body:JSON.stringify({subject:'student',courseId:id})})).status,200);
  const courses=await (await fetch(origin+'/api/student/courses',{headers:{Cookie:student}})).json();
  assert.ok(courses.some(course=>course.title==='Curso protegido'));
  assert.equal((await fetch(origin+'/api/enrollments',{method:'POST',headers:{Cookie:producer},body:'{}'})).status,403);
  await fetch(origin+'/auth/logout',{method:'POST',redirect:'manual',headers:{Cookie:student,Origin:origin}});
  assert.equal((await fetch(origin+'/api/student/courses',{headers:{Cookie:student}})).status,401);
  assert.equal((await fetch(origin+'/auth/inexistente')).status,404);
});
