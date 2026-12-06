# Ávila Analytics

Análise de produto do ecossistema Ávila. O painel mostra tráfego, eventos, jornadas de visitantes e funis de conversão. A Academy é o primeiro produto a ser medido, e o serviço já foi pensado para atender vários projetos.

O ponto de partida foi o [OpenPanel](https://github.com/Openpanel-dev/openpanel), avaliado no commit `3060ca10213693cf0385be2713c8743d16733a2b`. Dele foram aproveitados os padrões de interação: indicadores com comparação, tabelas que viram filtro com um clique, fluxo de eventos, perfis com linha do tempo e funis por janela de tempo. **Nenhum código do OpenPanel foi copiado.** O OpenPanel é distribuído sob AGPL-3.0 e possui diretrizes de marca. Copiar código levaria as obrigações da AGPL a este repositório, que é privado. A implementação, o nome e a identidade visual são próprios.

## Por que não rodar o OpenPanel

O OpenPanel exige Docker, PostgreSQL, ClickHouse, Redis, Redpanda e pnpm, além de Next.js e TanStack Start no painel. É uma arquitetura adequada para bilhões de eventos, mas grande demais para o volume do piloto e alheia ao padrão do repositório: Node 24, TypeScript nativo, `node:sqlite` e interface sem framework. Este serviço segue o mesmo padrão da Academy e pode ser executado e testado sem provisionar infraestrutura.

## Executar

```sh
npm run analytics:seed   # dados fictícios de 90 dias para as duas academias locais
npm run analytics        # http://localhost:3100
```

O seed não sobrescreve projetos existentes. Use `node analytics/seed.ts --reset` para recriar os dados de demonstração. Os dados ficam em `data/analytics.sqlite`, que não é versionado. Use `ANALYTICS_DATA_DIRECTORY` para escolher o diretório e `ANALYTICS_PORT` para a porta.

Para um projeto real:

```sh
node analytics/cli.ts project:create minha-academia "Minha academia"
node analytics/cli.ts client:create minha-academia browser "Site" https://minha.academia.com.br
node analytics/cli.ts client:create minha-academia server "Servidor"   # o segredo é exibido uma única vez
```

## Telas

- **Visão geral**: visitantes únicos, sessões, visualizações, páginas por sessão, taxa de rejeição e duração média, com variação sobre o período anterior. O gráfico compara os dois períodos. As tabelas de origens, páginas e tecnologia aplicam um filtro a todo o painel quando você clica em uma linha.
- **Eventos**: fluxo com propriedades e contexto de cada evento, filtro por nome e por `propriedade=valor`. A aba Estatísticas mostra total, variação, perfis únicos e tendência por evento.
- **Funis**: de 2 a 8 etapas, com condições por propriedade ou caminho, janela de conversão e contagem por sessão ou por perfil. Para cada etapa: conversão, perda, mediana de tempo até a próxima etapa e quem abandonou, com link para a jornada.
- **Perfis**: identificados e anônimos, com busca. O perfil mostra métricas, propriedades e a jornada agrupada por sessão.
- **Sessões**: entrada, saída, origem, duração e linha do tempo com o tempo decorrido em cada evento.
- **Instalação**: clientes do projeto e exemplos de coleta.

Período, filtros e configuração do funil ficam na URL. Uma análise pode ser compartilhada ou reaberta como foi deixada. O painel tem tema claro e escuro e se adapta a telas pequenas.

## Coleta

`POST /api/track` recebe `{"type":"track"|"identify","payload":{...}}` com no máximo 16 KiB.

- `track`: `name` e `properties` opcionais, com até 50 chaves de texto, número, booleano ou nulo. `profileId` é opcional no navegador e obrigatório no servidor.
- `identify`: `profileId`, `firstName`, `lastName`, `email` e `properties`. Quando vem do navegador, une a navegação anônima do dispositivo ao perfil.

O cliente de navegador é autorizado pela origem exata cadastrada e recebe CORS somente dessa origem. O cliente de servidor é autorizado pelo segredo enviado em `analytics-client-secret`, guardado como hash SHA-256. Eventos de servidor, como um pagamento confirmado, entram na sessão aberta do perfil, quando houver, e nunca criam sessão.

O script `tracker.js` registra `page_view` no carregamento e nas mudanças de rota por `history`. Ele expõe `avilaAnalytics.track`, `identify`, `page` e `clear`. Chamadas feitas antes do carregamento podem ser enfileiradas em `window.avilaAnalytics = [['track', 'evento', {...}]]`.

## Definições

- **Sessão**: eventos do mesmo dispositivo sem intervalo maior que 30 minutos.
- **Visitante único**: perfil distinto entre as sessões iniciadas no período. Sem cookies, um visitante anônimo que volta em outro dia conta como novo. A identificação resolve isso para pessoas logadas.
- **Rejeição**: sessão com no máximo uma página vista.
- **Duração**: do primeiro ao último evento da sessão, incluindo as rejeições.
- **Comparação**: se o período atual ainda não terminou, o período anterior cobre o mesmo tempo decorrido.
- **Funil**: as etapas precisam ocorrer em ordem, com horário estritamente crescente e dentro da janela contada a partir da primeira etapa. Um mesmo evento não preenche duas etapas. Quando há várias tentativas, vale a de início mais recente.
- **Fuso**: os dias seguem o fuso do projeto (`America/Sao_Paulo` por padrão). O deslocamento é calculado no início do período. Em fusos com horário de verão, os baldes posteriores à mudança podem ficar deslocados em uma hora.

## Privacidade

- Sem cookies e sem armazenamento local no navegador. O sinal Global Privacy Control desativa a coleta.
- O IP não é gravado. O visitante anônimo é um hash de sal diário, projeto, IP e navegador. O sal é apagado após um dia, portanto os hashes antigos não podem ser recalculados.
- Robôs conhecidos e navegadores automatizados são descartados.
- `node analytics/cli.ts profile:delete <projeto> <profileId>` remove perfil, eventos e sessões, atendendo pedidos de exclusão de titulares.

Antes de identificar pessoas em produção, a Academy precisa informar a coleta na política de privacidade e definir a base legal e o prazo de retenção.

## Segurança

**O painel ainda não tem login.** O servidor escuta somente em loopback, e o painel responde apenas aos hosts `localhost`, `127.0.0.1` e `analytics.localhost`, além dos hosts em `ANALYTICS_DASHBOARD_HOSTS`. Isso bloqueia DNS rebinding, mas não substitui autenticação. Antes de publicar o painel, ele precisa usar o mesmo Auth OIDC da Academy (`auth.ts`), com papel administrativo por projeto. A rota de coleta e o `tracker.js` respondem em qualquer host, para ficarem atrás do proxy público.

As páginas do painel usam CSP sem scripts ou estilos inline e inserem os dados como texto, nunca como HTML. Atrás de um proxy, defina `ANALYTICS_TRUST_PROXY=1` para usar `X-Forwarded-For`.

## Estrutura

- `store.ts`: esquema, validação, sessões, perfis, identificação e exclusão.
- `context.ts`: navegador, sistema, dispositivo, origem do tráfego, UTM e identificador anônimo.
- `queries.ts`: períodos, filtros, visão geral, detalhamentos, eventos, perfis, jornadas, sessões e funis.
- `funnel.ts`: algoritmo de funil, independente do banco.
- `server.ts`: coleta, API do painel e arquivos da interface.
- `public/`: painel (`app.js`, `views.js`, `charts.js`, `ui.js`, `style.css`) e `tracker.js`.
- `seed.ts` e `cli.ts`: dados de demonstração e administração.
- `../test/analytics.test.ts`: algoritmo de funil, validação, autorização, sessões, identificação, ausência de IP gravado, períodos, consultas e HTTP. Roda com `npm test`.

## Limites e próximos passos

O SQLite atende ao piloto. Com 43 mil eventos, um funil de cinco etapas sobre 30 dias responde em cerca de 60 ms. Escritas são serializadas por transação. Quando o volume justificar, a troca natural é mover `events` para ClickHouse (o funil equivale a `windowFunnel`) ou para PostgreSQL particionado. `queries.ts` é a única camada que muda.

Pendências:

1. Login OIDC e papel administrativo por projeto no painel.
2. Instalar o `tracker.js` na Academy, identificar alunos pelo `sub` OIDC e enviar `purchase_completed` pelo webhook de pagamento.
3. Política de retenção com expurgo automático de eventos antigos.
4. Relatórios salvos, coortes e retenção semana a semana.
5. Localização por país, que depende de uma base GeoIP com licença compatível.
