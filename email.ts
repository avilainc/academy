import { postTransactionalEmailThroughN8n } from './n8n.ts';

export async function sendTransactionalEmail({to,subject,text,html=''}) {
  if(!/^\S+@\S+\.\S+$/.test(String(to??''))||!String(subject??'').trim()||String(subject).length>200||String(text??'').length>100000)throw Object.assign(new Error('E-mail inválido.'),{statusCode:400});
  if (process.env.N8N_EMAIL_WEBHOOK_URL && process.env.N8N_EMAIL_WEBHOOK_TOKEN) {
    return postTransactionalEmailThroughN8n({to, subject, text, html});
  }
  const endpoint=process.env.EMAIL_PROVIDER_URL;const token=process.env.EMAIL_PROVIDER_TOKEN;
  if(!endpoint||!token)throw Object.assign(new Error('Provedor de e-mail não configurado.'),{statusCode:503});
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({to,subject,text,html,from:process.env.EMAIL_FROM}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Object.assign(new Error('O provedor de e-mail recusou o envio.'),{statusCode:502});
  return {sent:true};
}
