# Runbooks • Ávila Academy

Servidor `applications`, app em `/opt/avila-academy/app`, serviço `avila-academy`, banco `academy_db`.
Build e deploy são feitos pelos scripts em `C:\Users\Administrator\Scripts\academy`.

## Publicar

1. `node publicar.ts --conferir`
2. Se houver migração nova, aplique antes (como `postgres`), por exemplo:
   `runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d academy_db -f migrations/postgres/013-sales-access.sql`
3. `node entregar.ts` (com `--migracoes-aplicadas` quando houve migração).
4. Confira `https://academy.avilaops.com/healthz` e `journalctl -u avila-academy -n 50`.

## Voltar uma versão

O `publicar.ts` restaura a versão anterior se o site não responder. Para voltar depois, publique o commit anterior com `--ref=`.
A migração 013 só acrescenta colunas e tabelas; a versão anterior funciona com ela aplicada.

## Banco apagado ou corrompido

O serviço reinicia em loop e o site responde 502; o journal mostra o código `3D000` quando o banco não existe.

1. Manifesto mais recente: `ls -1t /opt/avila-academy/app/backups/*.json | head -1`.
2. Restaure primeiro em um banco temporário e conte os registros.
3. Crie `academy_db` (dono `postgres`) e rode `pg_restore --exit-on-error --no-owner --no-privileges --single-transaction`.
4. O dump não leva permissões. Reaplique para `academy_app`: `USAGE` no esquema `academy`, `SELECT,INSERT,UPDATE,DELETE` nas tabelas
   (menos `schema_migrations`) e `EXECUTE` em `academy.resolve_domain(text)`.
5. Reinicie o serviço e rode `avila-academy-backup.service` e `avila-academy-backup-verify.service`.

## Pagamento não liberou o curso

Painel → Visão geral → Pendências mostra o motivo. Corrija (preço, produto, e-mail) e use "Tentar de novo".
Sem pendência: confira se o produto está ligado a um curso em Vendas → Produtos e se o evento chegou no histórico.

## Mídia, e-mail e domínio

- Mídia: "Tentar de novo" nas pendências; o `avila-academy-media.timer` processa a cada minuto.
- E-mail: "Tentar de novo" devolve a notificação para a fila do n8n.
- Domínio: Configurações → Diagnosticar mostra qual etapa falta (TXT, DNS ou certificado).
