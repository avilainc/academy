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

## Em validação externa

- Login OIDC com conta real de produção.
- Compra autorizada ponta a ponta no provedor de pagamento.
- Envio real de e-mails por SMTP/provedor.
- Teste do R2 produtivo com credenciais reais.
- Migração da base de produção quando a cópia real for disponibilizada.
- Backup externo e rotina automática de recuperação em ambiente real.

## Próximos blocos de desenvolvimento

### Produto e vendas

- Conectar a criação de produto aos eventos de pagamento e liberação de acesso.
- Completar recorrência, cobrança vencida, cancelamento e reembolso com provedor real.
- Criar regras de comissão e painel de pagamento para afiliados.

### Mensageria

### Domínios e operação

- Conectar o cadastro de domínio ao workflow Cloudflare com token interno.
- Sincronizar status do Custom Hostname, SSL e DNS.
- Automatizar atualização da origem/Caddy depois da validação.
- Exibir diagnóstico de DNS, certificado e propagação no painel.

### Qualidade e produção

- Validar fluxos com contas reais sem expor credenciais nos testes.
- Executar testes de navegador autenticados.
- Adicionar observabilidade, alertas de falha e reprocessamento de jobs.
- Documentar runbooks de deploy, rollback e recuperação.
