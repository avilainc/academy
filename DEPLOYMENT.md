# Ávila Academy • documentação de implantação

Este documento registra a implantação local e de produção realizada para a Academy. Nenhum segredo é armazenado aqui. As configurações privadas ficam somente no servidor e devem ser rotacionadas fora do repositório.

## Estado atual

- Aplicação: `https://academy.avilaops.com`
- Servidor: `applications`
- Diretório da aplicação: `/opt/avila-academy/app`
- Configuração privada: `/opt/avila-academy/config/academy.env`
- Serviço: `avila-academy.service`
- Porta interna: `127.0.0.1:3015`
- Proxy HTTPS: Caddy em `/etc/caddy/sites/academy.caddy`
- Domínios personalizados: `/etc/caddy/sites/academy-custom-domains.caddy`, sincronizado por `avila-academy-domains.timer`
- Banco: PostgreSQL `academy_db`, role restrita `academy_app`
- Objetos: Cloudflare R2 no bucket `avilaops-academy-media`
- Persistência da aplicação: `ACADEMY_STORAGE=postgres`
- Automação: n8n para cobrança e LiveKit
- OIDC: Auth Ávila em `https://auth.avilaops.com`

## Componentes publicados

### Aplicação

O serviço é executado com Node.js 24 e iniciado por:

```text
/usr/bin/node --env-file=/opt/avila-academy/config/academy.env server.ts
```

O unit file fica em `/etc/systemd/system/avila-academy.service`. Comandos operacionais:

```bash
systemctl status avila-academy
systemctl restart avila-academy
systemctl enable avila-academy
journalctl -u avila-academy -f
```

### Caddy e DNS

O Caddy encaminha `academy.avilaops.com` para `127.0.0.1:3015` e emite o certificado HTTPS automaticamente.

Domínios personalizados só entram no Caddy depois da verificação TXT feita no painel. O serviço `avila-academy-domains.service`, executado pelo timer a cada minuto, lê os hostnames verificados, gera blocos explícitos de proxy, valida o Caddy e recarrega a configuração somente quando houver alteração. O cliente ainda precisa apontar o DNS do hostname para o servidor ou proxy da Academy; nenhum domínio não verificado é publicado.

O registro DNS é um `A` proxied para o servidor `applications`. O certificado foi emitido e o endpoint externo respondeu `200`.

### PostgreSQL

As migrações publicadas são:

```text
migrations/postgres/001-academy.sql
migrations/postgres/002-training-commercial.sql
migrations/postgres/003-commercial-extensions.sql
migrations/postgres/004-affiliate-commissions.sql
migrations/postgres/005-commercial-audit.sql
migrations/postgres/006-academy-template.sql
migrations/postgres/007-academy-theme.sql
```

Elas cobrem academias, domínios, membros, cursos, módulos, aulas, matrículas, progresso, gravações, anexos, turmas, encontros, presença, feedback, atividades, limites, uso e eventos de pagamento.

As migrações devem ser aplicadas com uma conta administrativa. A aplicação usa somente a role restrita `academy_app`.

### Cloudflare R2

Foi criado um token de API R2 dedicado para a Academy com permissão `Workers R2 Storage Bucket Item Write`, limitado ao recurso do bucket `avilaops-academy-media`. Essa permissão permite leitura, gravação e listagem de objetos, sem acesso administrativo aos demais buckets.

As variáveis ficam em `/opt/avila-academy/config/academy.env`:

```text
R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
R2_BUCKET=avilaops-academy-media
R2_ACCESS_KEY_ID=<privado>
R2_SECRET_ACCESS_KEY=<privado>
```

O segredo nunca deve ser impresso, versionado ou enviado ao navegador.

## Integrações n8n

As chamadas de cobrança e LiveKit saem exclusivamente pelo n8n:

```text
N8N_PAYMENT_WEBHOOK_URL
N8N_LIVE_ROOM_WEBHOOK_URL
N8N_WEBHOOK_TOKEN
N8N_EMAIL_WEBHOOK_URL
N8N_EMAIL_WEBHOOK_TOKEN
```

O workflow `Academy - Operação Completa` concentra as entradas de cobrança, e-mail e LiveKit. A aplicação não chama os provedores diretamente. As operações são:

- `create-room` • criação de sala para um encontro.
- `create-token` • emissão de token para produtor ou aluno autorizado.

Cobrança e LiveKit permanecem autenticados pelo header `x-avila-webhook-token`; e-mail usa `Authorization: Bearer` conforme o contrato do nó de validação do workflow.

O checkout Mercado Pago é criado pelo workflow `Academy • Checkout Mercado Pago`, que utiliza a credencial de produção e retorna o `init_point`. A aplicação recebe notificações em `/api/webhooks/mercadopago`, valida o esquema de assinatura do Mercado Pago e persiste cada evento uma única vez por `provider + external_id`. O segredo `MERCADOPAGO_WEBHOOK_SECRET` ainda precisa ser cadastrado no ambiente e no painel do provedor antes da ativação do fluxo real.

## OIDC

O cliente confidencial `academy-web` está cadastrado no Auth com o retorno:

```text
https://academy.avilaops.com/auth/callback
```

A configuração privada fica separada em `/opt/avila-academy/config/oidc.env`, com permissão `600`, e é carregada pelo unit file junto com `academy.env`. O serviço valida PKCE, `state`, `nonce`, assinatura RS256, issuer, audience, expiração e associação do usuário à academia.

O endpoint em produção responde `302` para `auth.avilaops.com/oauth/authorize` com `redirect_uri=https://academy.avilaops.com/auth/callback`, PKCE e cookie `academy_state`. O login com uma conta real ainda depende de completar a autenticação e associar o subject em `ACADEMY_ADMINS` ou `ACADEMY_PRODUCERS`.

## Validações executadas

### Local

```bash
npm run preflight
npm test
npm run test:postgres
git diff --check
```

Resultado local registrado:

- suíte SQLite: 21 testes aprovados;
- suíte PostgreSQL local: 9 testes aprovados e 1 ignorado por exigir conexão privilegiada;
- preflight local aprovado;
- verificação de whitespace aprovada.

### Produção • validação atual

O health check executado após a publicação foi:

```bash
curl -fsS https://academy.avilaops.com/healthz
```

Resposta esperada:

```json
{
  "ok": true,
  "storage": "postgres",
  "database": true,
  "n8nPayments": true,
  "n8nLiveRoom": true
}
```

`/`, `/admin`, `/vendas`, `/training` e `/api/academy` retornaram HTTP 200. O endpoint `/api/academy` resolveu a academia Abraão por domínio.

O teste de integração R2 em produção foi concluído pelo backup externo e sua verificação:

```bash
ACADEMY_TEST_R2=1 \
node --env-file=/opt/avila-academy/config/academy.env \
--test test/postgres/recordings.test.ts
```

O dump real foi enviado ao bucket R2 `avilaops-academy-media`, baixado novamente pelo verificador e restaurado em banco descartável; o manifesto mais recente confirmou 94.093 bytes, SHA-256 consistente e restauração até a migration 007. O teste específico de upload de mídia retomável também foi executado no R2 produtivo com PostgreSQL, incluindo retomada, leitura e integridade.

## Procedimento de atualização

### Workers e backup

Os arquivos em `ops/` podem ser copiados para `/etc/systemd/system/` e habilitados depois de revisar o usuário, os caminhos e o arquivo de ambiente:

```bash
systemctl enable --now avila-academy-media.timer
systemctl enable --now avila-academy-domains.timer
systemctl enable --now avila-academy-backup.timer
systemctl start avila-academy-backup-verify.service
```

O backup só é considerado válido quando o serviço de verificação confirma o manifesto, o SHA-256 do objeto no R2 e consegue restaurá-lo em um banco PostgreSQL descartável. Após consultar as migrations restauradas, o banco temporário e os arquivos locais são removidos.

Para recuperação, use um banco de destino isolado e execute `RESTORE_CONFIRM=AVILA_RESTORE RESTORE_DATABASE_URL=... BACKUP_OBJECT_KEY=backups/postgres/<arquivo>.dump npm run restore:postgres`. O script exige confirmação explícita e nunca usa `DATABASE_URL` como destino.

No computador de desenvolvimento:

```powershell
npm test
tar --exclude=.env --exclude=node_modules --exclude=data --exclude=.git -cf - . |
  ssh applications 'tar -xf - -C /opt/avila-academy/app && systemctl restart avila-academy'
```

Depois da atualização:

```bash
ssh applications 'systemctl is-active avila-academy'
curl -fsS https://academy.avilaops.com/healthz
```

Não copie `.env` local para produção. O arquivo de produção deve ser atualizado separadamente e continuar com permissão `600`.

## Rollback

Antes de uma atualização de risco:

1. preservar a versão anterior da aplicação em um diretório de release;
2. verificar o estado do banco e do R2;
3. publicar a versão anterior no diretório ativo;
4. executar `systemctl restart avila-academy`;
5. confirmar `/healthz` e os logs do serviço.

Não executar `git reset --hard` no servidor para rollback. O rollback deve usar uma cópia explícita da release anterior.

## Pendências conhecidas

- cadastrar subjects adicionais de produtores conforme a operação crescer;
- executar compra real autorizada;
- realizar teste de capacidade autorizado com tráfego autenticado;
- validar o worker com uma gravação real e `MEDIA_TRANSCODE=true`;
- configurar e validar o provedor de e-mail em produção;
- concluir login OIDC com uma conta real e migrar dados caso exista uma base de origem.

O smoke test público de carga pode ser executado sem credenciais e sem mutações: `LOAD_TARGET=https://academy.avilaops.com LOAD_REQUESTS=100 LOAD_CONCURRENCY=10 npm run load:smoke`. Para uma validação autenticada, use `LOAD_COOKIE` ou `LOAD_AUTHORIZATION` e informe as rotas em `LOAD_PATHS`, sem salvar esses valores em arquivos. O teste não substitui um teste de capacidade autorizado com tráfego representativo.

Esses itens não invalidam o deploy técnico, mas ainda impedem declarar a plataforma equivalente a uma operação comercial madura.
