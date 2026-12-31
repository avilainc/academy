# Roadmap • Ávila Academy

## Concluído

- Multi-tenant com isolamento por academia em SQLite e PostgreSQL.
- Login OIDC/PKCE, perfis de produtor, administrador e aluno.
- Cursos, módulos, aulas, matrículas, progresso, trilhas e anexos privados.
- Captura de mídia com retomada, fila assíncrona e transcodificação opcional.
- Área do aluno com vitrine configurável por academia.
- White-label com nome, cor, tema, logo, favicon e domínio personalizado com verificação TXT.
- Limite comercial por armazenamento em MB/GB, com cálculo de uso em bytes e exibição amigável.
- Eventos de pagamento idempotentes e integração de cobrança via n8n.
- Processamento periódico de eventos de pagamento pendentes pelo n8n, através de rota interna autenticada e compatível com SQLite/PostgreSQL.
- Operações comerciais controladas pelo n8n para produtos, leads, contratos, assinaturas, reembolsos e afiliados, sem expor rotas administrativas.
- Módulo de vendas com produtos, assinaturas, contratos, leads, afiliados, comissões e reembolsos.
- Dashboard comercial com filtros, exportação e persistência por tenant.
- Backups locais e PostgreSQL com manifesto e verificação de restauração.
- Workflows versionados em `workflows/` para operação, notificações, cobrança, pagamentos, newsletter e domínios Cloudflare.
- Fila de notificações pendentes consumida pelo n8n em agenda de cinco minutos, com confirmação idempotente após SMTP.
- Newsletter registra campanhas e consulta supressões de opt-out antes do envio SMTP.
- Novo produto passa pelo workflow central do n8n, com validação autenticada e persistência idempotente na Academy.
- Produtos persistidos podem gerar checkout individual pelo fluxo de cobrança n8n, usando referência `product:<id>`.
- Newsletter agendada é processada pelo n8n somente após `scheduled_for`, com confirmação de `sent`.
- Preferências de notificação podem ser alteradas pelo painel ou pelo webhook autenticado do n8n e são aplicadas antes do enfileiramento de e-mails.
- Mensageria transacional usa templates por evento no n8n e mantém histórico de entrega persistido na Academy.

## Implementado em 31/12/2026 (somente PostgreSQL; ainda não publicado)

- Produto ligado a um curso: pagamento aprovado libera o acesso; reembolso, cancelamento e atraso além da carência retiram. Matrícula manual não é retirada.
- Assinaturas: renovação por pagamento, atraso automático e suspensão após a carência.
- Afiliados: comissão por produto, aprovação só após a garantia e registro do pagamento (a transferência é manual).
- Domínios: diagnóstico de TXT, DNS e certificado no painel; workflow de sincronização com a Cloudflare.
- Pendências no painel (mídia, pagamento, e-mail, domínio, assinatura) com reprocessamento; workflow de alerta por e-mail.
- Testes de navegador autenticados e runbooks em `docs/RUNBOOKS.md`.

## Em validação externa

- Login OIDC com conta real de produção.
- Compra autorizada ponta a ponta no provedor de pagamento.
- Envio real de e-mails por SMTP/provedor.
- Teste do R2 produtivo com credenciais reais.
- Migração da base de produção quando a cópia real for disponibilizada.
- Backup externo e rotina automática de recuperação em ambiente real.

## Próximos passos (dependem de decisão ou de serviço externo)

- Auth: enviar `email_verified` verdadeiro somente para e-mail confirmado; depois ligar `ACADEMY_CLAIM_BY_EMAIL=1`.
- Provedor de pagamento: o n8n precisa consultar o pagamento e enviar `reference`, `email` e `amount_cents` para `/api/webhooks/payments`. O aviso direto do Mercado Pago não traz esses dados.
- Reembolso de dinheiro no provedor continua manual.
- Importar e ativar no n8n `academy-dominios-status.json` e `academy-alertas.json` (este usa `ACADEMY_ALERT_EMAIL`, `ACADEMY_EMAIL_WEBHOOK_URL` e `ACADEMY_EMAIL_WEBHOOK_TOKEN`).
