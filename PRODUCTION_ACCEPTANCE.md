# Ávila Academy • aceite de produção

Este checklist separa o que já foi verificado tecnicamente do que depende de uma credencial, domínio ou operação autorizada. Nenhum segredo deve ser colocado neste arquivo.

## Verificado no ambiente publicado

- Origem HTTPS: `https://academy.avilaops.com`
- PostgreSQL, R2, n8n de cobrança e n8n de LiveKit configurados
- Worker de mídia e transcodificação FFmpeg ativos por timer
- Sincronização de domínios personalizados ativa por timer
- Backup PostgreSQL externo e restauração verificados
- Limite comercial somente por armazenamento em MB/GB
- Fluxos de cursos, alunos, trilhas, vendas, afiliados, leads, contratos, assinaturas e reembolsos persistidos

Comandos de verificação:

```bash
npm run acceptance:public
ssh applications "bash -lc 'set -a; source /opt/avila-academy/config/academy.env; set +a; cd /opt/avila-academy/app; node scripts/acceptance-production.mjs'"
curl -fsS https://academy.avilaops.com/healthz
ssh applications 'systemctl is-active avila-academy avila-academy-domains.timer avila-academy-backup.timer avila-academy-backup-verify.timer'
ssh applications 'systemctl start --wait avila-academy-backup-verify.service'
```

`npm run acceptance:public` valida as rotas públicas, o redirecionamento OIDC e os
recursos essenciais expostos pelo `/healthz`. Ele não substitui os aceites externos
que exigem conta real, DNS do cliente, destinatário de e-mail ou compra autorizada.

Depois de cadastrar os segredos dos webhooks financeiros, repita o aceite externo com:

```bash
REQUIRE_EXTERNAL_ACCEPTANCE=1 npm run acceptance:public
```

## Aceite externo necessário

### Login OIDC real

1. Associar o `subject` da conta de aceite em **Configurações • Membros**.
2. Abrir `https://academy.avilaops.com/auth/login`.
3. Concluir o login no Auth Ávila.
4. Confirmar retorno para `/admin` e acesso apenas ao tenant esperado.

### Domínio do cliente

1. Cadastrar um subdomínio no painel, por exemplo `cursos.cliente.com.br`.
2. Criar o CNAME `cursos.cliente.com.br` apontando para `academy.avilaops.com`.
3. Criar o TXT `_avila-academy.cursos.cliente.com.br` com o token exibido.
4. Clicar em **Verificar**.
5. Confirmar certificado HTTPS e marca da academia nesse hostname.

### E-mail transacional

1. Confirmar `EMAIL_PROVIDER_URL` e `EMAIL_PROVIDER_TOKEN` no ambiente privado.
2. Usar **Configurações • Testar e-mail transacional**.
3. Confirmar recebimento, remetente, reply-to e rodapé.

### Cobrança real

1. Cadastrar o segredo HMAC do webhook de pagamentos e o segredo do Mercado Pago.
2. Criar uma cobrança de teste autorizada pelo workflow n8n.
3. Concluir o checkout em modo de produção com autorização explícita.
4. Confirmar evento recebido, idempotência, venda processada e comissão calculada.
5. Confirmar o reembolso em ambiente autorizado antes de liberar a operação.

### Migração de dados

1. Receber uma cópia autorizada da base de origem.
2. Executar `npm run migrate:postgres` contra uma cópia descartável.
3. Conferir academias, membros, cursos, mídias, matrículas e eventos comerciais.
4. Repetir a migração para confirmar idempotência.
5. Só então executar a transferência para o banco de produção.

## Evidência esperada

Registrar data, responsável, tenant, resultado e referência do evento de cada aceite. Não registrar tokens, cookies, números completos de cartão, chaves privadas ou dados pessoais desnecessários.
