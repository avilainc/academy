# Workflows n8n • Ávila Academy

Exports JSON versionados para importação/revisão no n8n. Não há tokens, senhas ou chaves reais nos arquivos.

O workflow operacional publicado é `Academy - Operação Completa` • ID `ViDmD86keIqPWl3I`. Ele concentra e-mail transacional, checkout Mercado Pago, LiveKit, régua de cobrança, newsletter e solicitação de Custom Hostname Cloudflare.

- `academy-operacao-completa.json` • checkout, e-mail e LiveKit
- `academy-notificacoes.json` • notificações e mensageria
- `academy-cobranca.json` • régua de cobrança
- `academy-newsletter.json` • campanhas segmentadas
- `academy-novo-produto.json` • validação e persistência do cadastro de produto pelo n8n
- `academy-notification-preferences.json` • controle autenticado de preferências de mensageria
- `academy-pagamentos.json` • rotina agendada idempotente para processar eventos de pagamento pendentes pela rota interna autenticada
- `academy-comercial.json` • endpoint autenticado para operações controladas de produtos, leads, contratos, assinaturas, reembolsos e afiliados
- `academy-cloudflare-dominios.json` • DNS e Custom Hostname

No serviço n8n de produção, configure as variáveis `ACADEMY_ORIGIN`, `N8N_WEBHOOK_TOKEN`, `CLOUDFLARE_ZONE_ID` e `CLOUDFLARE_API_TOKEN`. Como o n8n bloqueia variáveis de ambiente dentro de nós por padrão em algumas instalações, o serviço também precisa de `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`. Os exports são modelos versionados; a operação de produção deve usar o workflow central publicado.

O `N8N_WEBHOOK_TOKEN` deve ser o mesmo token interno usado pela Academy. Nunca coloque esse valor em JSON versionado ou em nós Code. Os nós devem consumi-lo por `$env.N8N_WEBHOOK_TOKEN`.

O fluxo de newsletter registra a campanha em `/api/internal/newsletter/campaigns`, filtra destinatários em `/api/internal/newsletter/filter` e só então entrega pelo SMTP. Supressões podem ser administradas em `/api/admin/newsletter/suppressions`; o workflow nunca deve enviar diretamente para uma lista sem passar pelo filtro.

O fluxo de Novo Produto recebe `POST /webhook/academy-product-v1`, valida o tipo e o título, e persiste pelo endpoint interno autenticado `/api/internal/products`. No ambiente de produção ele também está conectado ao workflow central `Academy - Operação Completa`.
