export async function searchOidcDirectory(query) {
  const value=String(query??'').trim();
  if(value.length<2||value.length>160)throw Object.assign(new Error('Informe pelo menos 2 caracteres.'),{statusCode:400});
  const endpoint=process.env.OIDC_DIRECTORY_URL;
  const token=process.env.OIDC_DIRECTORY_TOKEN;
  if(!endpoint||!token)throw Object.assign(new Error('Diretório OIDC não configurado para esta instalação.'),{statusCode:503});
  const url=new URL(endpoint);url.searchParams.set('q',value);url.searchParams.set('limit','25');
  const response=await fetch(url,{headers:{Accept:'application/json',Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Object.assign(new Error('Diretório OIDC indisponível.'),{statusCode:502});
  const body=await response.json();const entries=Array.isArray(body)?body:(Array.isArray(body.users)?body.users:Array.isArray(body.results)?body.results:[]);
  return entries.slice(0,25).map(user=>({subject:String(user.sub??user.subject??user.id??''),name:String(user.name??user.display_name??user.preferred_username??''),email:String(user.email??'')})).filter(user=>user.subject&&user.name||user.email);
}
