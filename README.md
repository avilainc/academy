# Ávila Academy

Plataforma white label da Ávila Ops para produtores organizarem cursos, treinamentos e mentorias com sua própria marca. O primeiro ambiente de desenvolvimento é a Academia do Abraão.

## Primeiro incremento

O professor informa curso, módulo e título, seleciona uma fonte e grava no navegador. Há quatro modos de captura: câmera e microfone, tela e microfone, tela com câmera sobreposta e microfone, ou apenas microfone. Ao finalizar, pode assistir, baixar o arquivo e reabrir o rascunho após recarregar a página.

A marca é selecionada pelo domínio. Os dois ambientes de desenvolvimento têm origens distintas e cada navegador armazena os próprios rascunhos em IndexedDB. O servidor conhece as marcas locais e a origem de produção. O piloto inclui sessões OIDC de produtor/aluno, biblioteca no servidor, catálogo, matrículas e reprodução autorizada. O estado funcional está no [roadmap](ROADMAP.md) e o procedimento de produção está em [DEPLOYMENT.md](DEPLOYMENT.md).

**Estado de produção •** a publicação pública, DNS/HTTPS de `academy.avilaops.com`, o redirecionamento OIDC, o acesso ao R2, a rotina externa de backup e o endpoint autenticado de e-mails via n8n/SMTP já foram configurados. Ainda faltam login com conta real, teste de entrega de e-mail, compra autorizada ponta a ponta e eventual migração de dados de uma base de origem.

`GET /healthz` é um health check local sem autenticação. Ele informa se a aplicação e o banco respondem, o modo de storage e apenas a presença das configurações n8n, sem revelar tokens.

A vitrine do aluno é orientada por templates por academia. `grid` organiza cursos em cards; `list` prioriza uma lista compacta e pode ser trocado por outro template sem alterar cursos, matrículas ou progresso. No ambiente local, use `ACADEMY_TEMPLATE_ABRAAO` e `ACADEMY_TEMPLATE_DEMO` para escolher a organização de cada marca.

## Executar

Requer Node.js 24. O aplicativo usa APIs nativas de Node e do navegador. A camada PostgreSQL utiliza o driver pg e o acesso privado ao R2 utiliza o AWS SDK S3, com versões registradas no package-lock.json.

```sh
npm ci
npm start
```

Antes de iniciar uma configuração específica, execute `npm run preflight`. O comando verifica Node, SQLite local e, quando `ACADEMY_STORAGE=postgres`, a conexão PostgreSQL, o schema de migrações e a configuração de objetos. Também identifica configuração OIDC parcial e segredo HMAC de webhook curto, sem imprimir valores sensíveis.

Para processar gravações de forma assíncrona com FFmpeg, use `MEDIA_ASYNC_PROCESSING=true MEDIA_TRANSCODE=true npm run media:process`. Em PostgreSQL, o worker aceita `MEDIA_TENANTS` separado por vírgulas, por exemplo `MEDIA_ASYNC_PROCESSING=true MEDIA_TRANSCODE=true MEDIA_TENANTS=abraao,demo npm run media:process:postgres`; `MEDIA_TENANT` continua compatível para uma única academia. O worker publica somente mídias transcodificadas e registra tentativas e falhas em `media_jobs`.

A busca administrativa de alunos usa `OIDC_DIRECTORY_URL` e `OIDC_DIRECTORY_TOKEN`. O endpoint recebe `q`, limita a resposta a 25 pessoas e retorna somente identificador, nome e e-mail normalizados.

O teste de envio usa `N8N_EMAIL_WEBHOOK_URL` e `N8N_EMAIL_WEBHOOK_TOKEN` por meio de `POST /api/admin/email/test`. Em produção, a entrada de e-mail pertence ao workflow unificado `Academy - Operação Completa`, que valida o token próprio da Academy e entrega pelo SMTP configurado no n8n. `EMAIL_PROVIDER_URL` e `EMAIL_PROVIDER_TOKEN` permanecem como fallback compatível.

Administradores também podem manter os membros de cada academia em **Configurações • Membros da academia**. O cadastro salva o `subject` OIDC e o papel (`admin`, `producer` ou `student`) no tenant; `ACADEMY_ADMINS` e `ACADEMY_PRODUCERS` continuam disponíveis como bootstrap para o primeiro acesso.

O checkout usa o workflow publicado `Academy • Checkout Mercado Pago` no n8n. Ele cria uma preferência no Mercado Pago e devolve o link `init_point`; nenhuma compra é criada durante os testes automatizados. O retorno de eventos está disponível em `/api/webhooks/mercadopago`, com validação da assinatura `x-signature`, `x-request-id` e `data.id`, além de deduplicação pelo identificador externo. Para ativar a confirmação real, configure `MERCADOPAGO_WEBHOOK_SECRET` no ambiente de produção e aponte a notificação do checkout para essa rota.

O processamento assíncrono de mídia é ativado por `MEDIA_ASYNC_PROCESSING=true`: a finalização coloca a gravação na fila e o worker `avila-academy-media.timer` a processa. Em produção, o FFmpeg foi instalado, validado com uma conversão real de teste e configurado por `FFMPEG_PATH=/usr/bin/ffmpeg` com `MEDIA_TRANSCODE=true`.

Para repetir toda a validação local, use `npm run test:all`. A suíte SQLite é obrigatória; a suíte PostgreSQL usa `DATABASE_URL` e `POSTGRES_ADMIN_TEST_URL` quando configuradas e cobre migração, HTTP, anexos, treinamentos e operação comercial.

Abra http://abraao.localhost:3000 para o piloto ou http://demo.localhost:3000 para a segunda marca. O endereço http://localhost:3000 também apresenta o estúdio do Abraão e possui armazenamento próprio. O servidor escuta somente em loopback. A variável PORT permite ajustar a porta.

Em um navegador desktop com os recursos de captura disponíveis, preencha os três campos, escolha a fonte e clique em **Iniciar gravação**. Autorize o microfone e, quando solicitado, escolha a janela ou tela. Clique em **Finalizar gravação**, confira a prévia e salve uma cópia com **Baixar gravação**.

## Limites desta versão

A captura usa áudio do microfone. A seleção de tela depende do navegador. O estúdio grava as partes em IndexedDB durante a captura e monta o arquivo para revisão ao finalizar. Use aulas curtas no piloto e baixe uma cópia. Fechar a aba perde o intervalo que ainda não foi entregue pelo gravador ou confirmado no armazenamento local. As partes já confirmadas podem ser recuperadas como trecho parcial. Limpar os dados do navegador remove os rascunhos. Esta versão se destina a desenvolvimento local.

## Estrutura e verificação

- `server.ts` resolve a marca e serve os arquivos da interface.
- `public/studio.js` controla permissões, captura, revisão e download.
- `public/composition.js` combina slides e câmera em um vídeo.
- `public/storage.js` grava mídia e metadados na mesma transação.
- `npm test` verifica marcas por domínio e rejeição de domínio desconhecido.
- O fluxo de CI executa também `test/browser.cjs` no Chromium com dispositivos simulados para verificar gravação, persistência e separação dos rascunhos por origem.

## Biblioteca persistente e login OIDC

O estúdio agora permite enviar o rascunho ao servidor após a revisão. A transferência de arquivos importados e rascunhos antigos ocorre em partes de 4 MiB e pode ser retomada clicando novamente em salvar. O identificador remoto permanece no rascunho local. Partes repetidas são aceitas apenas se os bytes coincidirem. A biblioteca lista as aulas da academia por curso e módulo e permite abrir gravações concluídas.

No desenvolvimento local, os metadados e as partes de vídeo usam SQLite nativo do Node, no diretório `data`, para permitir execução e testes sem provisionar infraestrutura. A publicação comercial usa PostgreSQL e objetos privados no R2. Os dados locais não são versionados; defina `DATA_DIRECTORY` para um volume persistente e faça backup consistente do SQLite, incluindo o WAL ou usando a API de backup.

A biblioteca exige sessão de produtor. O login usa o Auth da Ávila Ops com código de autorização, PKCE S256, state, nonce e validação RS256 do ID token. A origem de produção é `https://academy.avilaops.com`; concluir um login com uma conta real ainda é uma validação operacional. Configure no ambiente do processo, sem versionar segredos:

- OIDC_CLIENT_ID e OIDC_CLIENT_SECRET do cliente cadastrado no Auth.
- PUBLIC_ORIGIN com a origem exata do piloto, sem barra final.
- ACADEMY_PRODUCERS com JSON que associa academia aos subjects OIDC autorizados, por exemplo `{"abraao":["subject-do-produtor"]}`.
- ACADEMY_ADMINS opcional com JSON que associa academia aos subjects administrativos, por exemplo `{"abraao":["subject-do-admin"]}`. Administradores recebem acesso de equipe às APIs e ao painel `/admin`.
- Registrar no Auth a URI PUBLIC_ORIGIN seguida de `/auth/callback`.

O servidor local reconhece `abraao.localhost` e `demo.localhost`. No painel, o produtor pode cadastrar um domínio personalizado; depois de publicar o TXT `_avila-academy.<hostname>`, a verificação ativa a resolução da marca para esse hostname nos adapters SQLite e PostgreSQL. Em produção, a sincronização do Caddy publica somente domínios verificados e gerencia o HTTPS. A configuração atual habilita login em uma origem por instância. As sessões têm duração de oito horas, ficam em memória e são invalidadas ao reiniciar. O botão Sair encerra a sessão da Academy. Sem credenciais OIDC configuradas, o estúdio local funciona e a biblioteca permanece protegida.

A integração usa os endpoints publicados pelo discovery do Auth. O cliente real está cadastrado, a origem está publicada e o redirecionamento PKCE foi validado; ainda falta concluir uma autenticação com conta real e confirmar o subject administrativo.

## Próximas entregas

As entregas externas restantes são a validação com contas, pagamentos, e-mail e dados reais de produção; os adapters de processamento assíncrono, PostgreSQL, objetos, domínios, mentorias, vídeo ao vivo e pagamentos já estão implementados.

## Catálogo do produtor

A seção Meus cursos cria cursos com descrição, módulos ordenados e aulas vinculadas às gravações concluídas. O produtor pode renomear cursos, módulos e aulas e mover módulos para cima. A API exige a mesma sessão de produtor da biblioteca e verifica a academia em cada acesso e vínculo.

Uma aula pode ser marcada como publicada ou voltar a rascunho. Esse estado controla a visibilidade da aula para alunos com matrícula ativa. A ordenação dos módulos exige a lista completa sem duplicações e é aplicada em uma única transação.

O estúdio permite pausar, continuar e finalizar uma captura pausada. Os testes do navegador exercitam pausa e retomada nos quatro modos de gravação.

## Preparar e importar aulas

Use **Testar câmera e microfone** para abrir a prévia antes de gravar. O indicador mostra o nível do microfone, sem reproduzir sua voz nos alto-falantes. A fonte de captura fica fixa durante a prévia. Para mudar de fonte, use **Encerrar prévia**, que libera câmera, microfone e compartilhamento de tela. Preencha os dados da aula e clique em **Iniciar gravação** quando estiver pronto. O botão de início direto continua disponível e solicita as permissões quando necessário.

Também é possível selecionar uma aula já gravada em **Importar aula gravada**. São aceitos arquivos com MIME MP4, WebM ou Ogg, de áudio ou vídeo, não vazios e de até 1 GiB. Curso e módulo são obrigatórios. Se o título estiver vazio, ele é sugerido pelo nome do arquivo. O arquivo passa a ser um rascunho local revisável, com o mesmo envio retomável ao servidor. Compatibilidade de reprodução depende dos codecs suportados pelo navegador. O limite de armazenamento local também depende do espaço e da quota do navegador.

Os testes do Chrome verificam liberação dos dispositivos ao encerrar a prévia, prévia sem início de gravação, gravação e pausa nos quatro modos, importação com persistência após recarregar e rejeição de formato incompatível. O cliente OIDC real já está cadastrado. O envio com conta real continua pendente de implantação e validação.

## Alunos, matrículas e progresso

A rota `/aluno` apresenta os cursos liberados para a conta autenticada. O aluno pode selecionar uma aula, retomar o ponto salvo e marcar conclusão. O player salva a posição durante a reprodução, ao pausar e ao encerrar. A reprodução suporta HTTP Range, inclusive pedidos que cruzam as partes do upload. O progresso fica persistido por matrícula e aula.

No catálogo do produtor, a seção Alunos libera cursos pelo identificador estável da conta no Auth (`sub` OIDC), revoga e reativa matrículas. A busca por nome/e-mail usa o adaptador configurado em `OIDC_DIRECTORY_URL` e `OIDC_DIRECTORY_TOKEN`. Reativar a mesma matrícula preserva seu progresso.

O login agora cria uma sessão de aluno para contas OIDC válidas que não constam na configuração de produtores. Essa sessão só acessa conteúdo com matrícula ativa. As APIs de catálogo, gravações e matrículas continuam exclusivas dos produtores. A área do aluno só recebe aulas publicadas com mídia concluída, dentro da própria academia. Cada nova requisição de vídeo e progresso verifica novamente a matrícula. Bytes já recebidos pelo navegador não podem ser revogados.

Os testes de sessão usam tokens RS256 assinados por uma chave gerada no próprio teste e respostas locais para os endpoints do provedor. Eles verificam separação de papéis, CSRF e encerramento de sessão pelo servidor HTTP real. Isso não substitui a validação com o Auth em produção, ainda pendente de implantação e acesso com uma conta real.

Os testes de aprendizagem verificam matrícula, isolamento entre academias e alunos, publicação, ocultação de rascunhos, revogação, reativação, persistência do progresso após reinício e leitura de trechos do vídeo. A persistência desta etapa continua em SQLite.

## Materiais complementares

Cada aula aceita PDF, PNG, JPEG, TXT e ZIP de até 25 MiB por arquivo. O produtor pode enviar, baixar e remover materiais no catálogo. Cada envio usa um identificador para que repetir a mesma requisição não duplique o arquivo. Reutilizar o identificador com conteúdo diferente é recusado.

O aluno vê os materiais junto ao player. Cada download verifica academia, matrícula ativa e publicação da aula. Os arquivos são entregues como anexos para download, com proteção contra interpretação do conteúdo pelo navegador. Os testes cobrem repetição de upload, conflito, isolamento, persistência após reinício e revogação do download. Nesta etapa os arquivos ficam no SQLite do piloto.

## Cadastro real no Auth

Em 17/11/2026 foi cadastrada a aplicação `academy`, com cliente confidencial `academy-web` e retorno exato `https://academy.avilaops.com/auth/callback`. A origem está publicada em produção com HTTPS. A aplicação permanece restrita no Auth, e os produtores ainda precisam ser associados a contas reais para o aceite operacional.

O endpoint real de tokens reconheceu a credencial. Uma requisição de verificação com código deliberadamente inválido retornou `invalid_grant`, em vez de `invalid_client`. Essa verificação não é um login concluído.

A configuração privada está no servidor applications em `/opt/avila-academy/config/oidc.env`, com permissão 600. Ela não está no GitHub. Não imprima nem copie seu conteúdo para logs. O script `scripts/register-auth.cjs` documenta o cadastro e confere o cliente existente sem rotacionar o segredo. Ele depende do Prisma e da configuração de banco do container do Auth e recebe como argumento o caminho do arquivo privado. Para conferir um cadastro existente, o arquivo correspondente precisa estar disponível nesse caminho. Após o cadastro, as cópias temporárias foram removidas do container do Auth.

## Salvamento e envio durante a captura

O gravador salva as partes em transações IndexedDB com durabilidade estrita aproximadamente a cada segundo, conforme a entrega de dados pelo navegador. Use **Enviar ao servidor durante a gravação** para ativar a sincronização. É preciso estar autenticado como produtor. O gravador continua salvando localmente se o envio falhar.

As capturas novas usam segmentos de rede de 256 KiB. Só segmentos completos são enviados enquanto a captura está aberta. Ao finalizar, o restante é enviado e o cliente confirma tamanho total e quantidade de segmentos. O servidor rejeita a finalização com contadores divergentes. A criação também usa um identificador estável, evitando duplicar uma gravação quando a resposta de criação se perde.

Quando a conexão retorna, o gravador ativo tenta sincronizar novamente. Após encerrar a captura, **Salvar aula no servidor** permite retomar manualmente. O envio é serializado por rascunho, consulta as partes já confirmadas e preserva os limites de segmento durante toda a retomada.

Uma captura interrompida aparece como trecho parcial. **Finalizar trecho recuperado** permite revisar, baixar e enviar as partes que chegaram a ser salvas. Um trecho interrompido pode precisar de processamento para reprodução completa em todos os navegadores. Se a quota local se esgotar, o gravador para e oferece download dos dados disponíveis na sessão. Mantenha uma cópia antes de fechar a página.

O teste do Chrome provoca uma falha abrupta do renderer durante uma captura já parcialmente salva e verifica recuperação na mesma origem. Outro cenário usa transporte simulado para verificar envio antes do encerramento, perda de uma resposta, retomada e igualdade dos bytes enviados com o arquivo local. O backend real é testado separadamente para idempotência, ordem e finalização. A validação do envio com conta real continua pendente de implantação.

## PostgreSQL no applications

O esquema PostgreSQL contém academias, domínios, membros, cursos, módulos, aulas, matrículas, progresso e anexos. Mídias e anexos têm referências a chaves privadas de objetos e hashes. A suíte PostgreSQL produtiva validou o adapter HTTP, isolamento, migração idempotente, objetos, treinamentos e operação comercial com as credenciais disponíveis. A migração dos dados definitivos e o aceite com usuários reais continuam sendo operações separadas.

A migração `migrations/postgres/001-academy.sql` é transacional e repetível. As tabelas usam Row Level Security com academia obrigatória, além de chaves estrangeiras compostas que impedem vínculos entre academias. O usuário `academy_app` não é proprietário do esquema e não tem privilégios de superusuário, criação de bancos/roles ou bypass de RLS.

O adapter abre uma transação por operação, define a academia com `SELECT set_config('academy.tenant', $1, true)` e usa a mesma conexão até commit/rollback. Em PostgreSQL, o produtor cadastra o hostname em **Configurações • Domínio personalizado**. A Academy devolve um token para o registro TXT `_avila-academy.<hostname>`; depois de publicado, o botão de verificação consulta o DNS e marca o domínio como ativo. Somente domínios verificados resolvem para a academia no HTTP. Consultas sem contexto não veem dados. A RLS protege os dados de cada academia.

**O runtime padrão ainda utiliza SQLite.** O modo PostgreSQL é opt-in pelo adapter HTTP documentado ao final deste arquivo. A ativação não copia automaticamente as gravações existentes.

A configuração privada está em `/opt/avila-academy/config/postgres.env`, com permissão 600 e sem cópia no GitHub. O script `scripts/provision-postgres.py` roda no applications com privilégios administrativos, recebe os caminhos da migração e de `test/postgres/isolation.sql`, reutiliza a credencial existente sem rotação e verifica a conexão do usuário da aplicação.

Os testes SQL verificam leitura/alteração/exclusão/inserção entre academias, rejeição de módulo vinculado ao curso de outra academia, bloqueio de DDL e ausência de dados sem contexto. Eles rodam em transação com rollback; a execução produtiva passou com nove testes ativos e um teste privilegiado ignorado por não receber uma conexão administrativa de teste. O GitHub Actions possui um job PostgreSQL independente para reaplicar a migração e repetir essas verificações.

## Cópia inicial e restauração do PostgreSQL

Os scripts `backup:postgres`, `backup:postgres:verify` e `restore:postgres` criam, verificam e restauram um dump privado no R2. O serviço automático de verificação confirma o manifesto, o SHA-256 e restaura o dump mais recente em um PostgreSQL descartável, consultando as migrations aplicadas antes de removê-lo. O backup atual foi validado até a migration 007 no servidor de produção; os timers diário de backup, verificação e worker de mídia estão habilitados.

Essa validação cobre o novo banco PostgreSQL local. O migrador foi executado em banco preparado e também testado com uma cópia SQLite populada. A base de produção contém somente a academia inicial e não foi encontrada uma base de origem para migrar; se houver uma fonte externa, ela ainda precisa ser fornecida.

## Camada de acesso PostgreSQL

`persistence/postgres.ts` implementa o pool e as transações com contexto de academia, parâmetros SQL e search_path fixo. O usuário da conexão é verificado para recusar superusuário, bypass de RLS ou proprietário do esquema. Contexto, limites de consulta e locks valem apenas durante a transação. O callback recebe uma conexão que deixa de aceitar consultas após o encerramento.

Falhas provocam rollback antes de devolver a conexão ao pool. Uma operação que captura um erro SQL e tenta confirmar a transação abortada também é recusada. Não há repetição automática de callbacks, pois eles podem conter efeitos externos.

`persistence/courses.ts` implementa criação e leitura de cursos, inclusão concorrente de módulos e reordenação atômica. As operações de ordenação bloqueiam o curso pai para evitar posições duplicadas. A leitura usa um snapshot repetível para manter os módulos e aulas consistentes.

`npm run test:postgres` requer DATABASE_URL de um usuário restrito e esquema já migrado. O teste usa identificadores temporários, verifica concorrência, isolamento, rollback e conexão fora de escopo e remove seus próprios dados ao terminar. Ele passou no PostgreSQL produtivo com nove testes ativos; o caso de conexão privilegiada só roda quando `POSTGRES_ADMIN_TEST_URL` é fornecida.

Sem `DATABASE_URL`, `npm run test:postgres` marca os testes PostgreSQL como skipped de forma explícita; a suíte SQLite continua obrigatória e executável localmente.

Nesta máquina, a validação local foi executada em um banco isolado temporário, com o role restrito `academy_app`. As migrações 001, 002 e 003 foram aplicadas e `npm run test:postgres` passou com nove testes ativos e um ignorado por exigir conexão privilegiada, incluindo contrato HTTP, migração populada idempotente, fluxo completo de treinamentos com replay, operação comercial idempotente e trilhas. Essa validação usa dados temporários locais e não substitui a verificação em um ambiente de produção.

O modo SQLite continua sendo o padrão para desenvolvimento sem configuração de banco. O modo PostgreSQL exige `ACADEMY_STORAGE=postgres`; definir apenas `DATABASE_URL` não altera a persistência do servidor.

## Aprendizagem no repositório PostgreSQL

A camada PostgreSQL inclui criação concorrente de aulas, publicação/rascunho, matrícula idempotente, revogação/reativação e progresso por aluno. A criação de aula exige mídia com estado ready na mesma academia. As leituras do aluno filtram matrícula ativa, publicação e mídia concluída.

O salvamento de progresso mantém locks compartilhados de matrícula, aula e mídia até confirmar a gravação. A revogação e a publicação usam os locks de atualização do PostgreSQL. Assim, uma revogação confirmada bloqueia novas operações, e a reativação mantém os dados anteriores. Uma conclusão já registrada não é apagada por um salvamento posterior de posição.

Os testes rodaram em banco local preparado com linhas temporárias de metadados. Verificaram isolamento entre academias e alunos, visibilidade de rascunhos, revogação, reativação, validação de progresso e ordem concorrente de aulas. Esses testes não representam a migração da base real nem o uso de objetos reais.

O adapter HTTP PostgreSQL/R2 está disponível de forma opt-in; a execução sem `ACADEMY_STORAGE=postgres` permanece no backend SQLite.

## Objetos privados e upload PostgreSQL

`persistence/recordings.ts` implementa criação idempotente, partes sequenciais, retomada, finalização com contadores obrigatórios e manifesto de reprodução. Cada gravação aceita até 1 GiB, em partes de até 8 MiB. Um lock na gravação serializa upload e finalização. Partes repetidas só são aceitas com mesmo tamanho e SHA-256. A RLS impede leitura e alteração de outra academia, inclusive reutilização de identificadores de upload.

As partes são objetos independentes, identificados por academia, gravação, sequência e hash. Isso mantém os segmentos de 256 KiB usados durante a captura sem depender do tamanho mínimo das partes do multipart S3. O banco recebe apenas referências e contadores, após a confirmação do objeto. Uma perda de resposta pode deixar um objeto sem referência, que a retomada reutiliza sem sobrescrever. O comando `TENANT=abraao npm run objects:orphans` faz uma varredura segura em modo simulação; somente `CLEANUP_ORPHANS=1 TENANT=abraao npm run objects:orphans` remove objetos sem referência, sempre limitado ao tenant informado.

`persistence/objects.ts` oferece R2 privado e um adapter de arquivos privados para desenvolvimento/testes. O R2 usa PUT condicional e não sobrescreve objetos existentes. A leitura de mídia verifica tamanho e SHA-256 antes de entregar os bytes e busca apenas as partes que cruzam o intervalo solicitado. O adapter de arquivos usa criação atômica e arquivos com permissão 600. Seu diretório não deve ser servido estaticamente.

Foi criado o bucket dedicado `avilaops-academy-media`, com r2.dev desativado e nenhum domínio público. A credencial tem permissão de objetos restrita a esse bucket. A configuração fica em `/opt/avila-academy/config/objects.env`, com permissão 600, usando R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID e R2_SECRET_ACCESS_KEY. Ela nunca deve ser enviada ao navegador, versionada ou impressa. A configuração e a derivação das credenciais seguem a [documentação oficial do R2](https://developers.cloudflare.com/r2/api/tokens/).

Os testes de integração passaram localmente e no ambiente produtivo com PostgreSQL e R2 reais. Os cenários cobrem falha antes da gravação, perda de resposta após persistir o objeto, retomada concorrente, conflito de bytes, ordem das partes, finalização divergente, isolamento, leitura parcial e verificação de integridade. A validação com conta OIDC real ainda depende da conta de aceite.

O CI executa os mesmos cenários de repositório com PostgreSQL 18 e o adapter de arquivos, sem credenciais de produção. Para a verificação real autorizada no applications, execute `ACADEMY_TEST_R2=1 node --env-file=/opt/avila-academy/config/postgres.env --env-file=/opt/avila-academy/config/objects.env --test test/postgres/recordings.test.ts`. Esse comando cria e remove apenas seus próprios dados temporários.

O modo SQLite ainda é o piloto padrão. O modo PostgreSQL/R2 possui adapter HTTP para o fluxo principal, workers assíncronos com FFmpeg e migração populada validada localmente; permanece a validação com usuários reais.

### Adapter HTTP PostgreSQL/R2 local

O servidor agora pode executar as rotas HTTP sobre PostgreSQL com `ACADEMY_STORAGE=postgres`. Defina `DATABASE_URL` para o usuário restrito da aplicação e aplique a migração antes de iniciar. Para desenvolvimento local sem R2, os objetos ficam no diretório privado definido por `OBJECTS_DIRECTORY` (padrão `./data/objects`). Para usar R2, defina `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` e `R2_SECRET_ACCESS_KEY`; essas variáveis permanecem somente no processo do servidor.

```sh
ACADEMY_STORAGE=postgres DATABASE_URL=postgresql://... OBJECTS_DIRECTORY=./data/objects npm start
```

Os scripts `npm start`, `npm run dev` e `npm run preflight` carregam automaticamente o arquivo `.env` usando o suporte nativo do Node 24. Variáveis declaradas no shell continuam tendo precedência para testes temporários.

Essa seleção é explícita para evitar que uma configuração incompleta troque o piloto SQLite por acidente. O adapter HTTP cobre gravações retomáveis, cursos, módulos, aulas, matrículas, progresso, reprodução com HTTP Range, anexos autorizados e filas de mídia. A execução da migração dos dados reais e a validação com usuários reais continuam externas ao ambiente local.

Para migrar uma cópia local, aplique primeiro a migração SQL e execute o comando abaixo com `DATABASE_URL` e o mesmo destino de objetos usado pelo servidor. O processo é idempotente por identificador e não remove dados da origem. A transferência inclui gravações, cursos, anexos, matrículas, progresso, turmas, membros, encontros, presença, feedback, atividades, entregas, limites de uso, snapshots e eventos comerciais quando essas tabelas existirem na origem:

```sh
DATABASE_URL=postgresql://... OBJECTS_DIRECTORY=./data/objects npm run migrate:postgres
```

O migrador também transfere identidade white-label, domínios verificados, trilhas e os registros comerciais de afiliados, leads, contratos, assinaturas, reembolsos, comissões e auditoria. A operação é idempotente: registros existentes não são duplicados. O teste PostgreSQL `test/postgres/migration.test.ts` cria uma cópia temporária populada com gravação, curso, anexo, matrícula e progresso, executa o migrador duas vezes e confirma contagens, bytes e `duration_seconds` sem duplicação.

Para criar uma cópia local do piloto, incluindo `academy.sqlite`, WAL/SHM quando presentes e objetos privados, use `BACKUP_DIRECTORY=./backups npm run backup:local`. Cada cópia inclui `manifest.json` com tamanho e SHA-256; o script não inclui credenciais de ambiente.

Valide a cópia mais recente com `BACKUP_DIRECTORY=./backups npm run backup:verify`.

O arquivo `migrations/postgres/002-training-commercial.sql` prepara turmas, encontros, presença, feedback, limites, medição de uso e eventos de pagamento idempotentes. O provisionador aplica esse arquivo quando ele está junto da migração principal; as rotas, telas e testes locais dessas funções estão implementados.

No piloto SQLite, as rotas locais de turmas e encontros já estão disponíveis para produtores e alunos: `GET/POST /api/cohorts`, `GET/POST /api/cohorts/:id/members`, `GET/POST /api/cohorts/:id/sessions`, `GET /api/student/sessions`, `GET /api/student/cohorts/:id/activities`, `POST /api/student/activities/:id/submission`, `POST /api/sessions/:id/attendance` e `POST /api/sessions/:id/feedback`. O aluno só consegue consultar e entregar atividades, registrar presença e feedback quando pertence à turma ativa.

Também estão disponíveis no piloto os endpoints comerciais protegidos para produtor: `GET/PATCH /api/admin/limits`, `GET /api/admin/usage` e `POST /api/webhooks/payments`. Eventos de pagamento usam `provider + externalId` como chave idempotente e ficam registrados para processamento posterior; nenhuma cobrança real é enviada por essa rota. Em PostgreSQL, `PAYMENTS_WEBHOOK_SECRET` é obrigatório para aceitar o webhook sem sessão e a requisição precisa trazer `x-academy-signature` igual ao HMAC-SHA256 hexadecimal do corpo bruto.

Salas LiveKit podem ser criadas pelo produtor em `POST /api/sessions/:id/room`; participantes autorizados solicitam seu token em `POST /api/sessions/:id/room-token`. Ambas as rotas delegam ao workflow unificado n8n usando `N8N_LIVE_ROOM_WEBHOOK_URL` e `N8N_WEBHOOK_TOKEN`, enviando `provedor=livekit` e uma ação (`create-room` ou `create-token`). A resposta inclui `livekitUrl` para o cliente web conectar a câmera, o microfone e as faixas dos participantes. Sem o workflow configurado, falham fechadas com `503` e não chamam o provedor diretamente.

O workflow n8n `Academy • LiveKit` mantém o endpoint de comandos autenticado em `/webhook/academy-livekit-command`, separado do endpoint de eventos configurado na LiveKit. O comando usa a credencial de serviço JWT do projeto e não expõe o API secret no navegador. A página `/training` solicita o token somente depois da autorização de membro e conecta ao LiveKit pelo cliente web.

O processamento local é disparado por `POST /api/admin/payments/process`. Eventos conhecidos de pagamento, reembolso e cancelamento avançam para `processed`; tipos desconhecidos vão para `ignored`, sem chamadas externas.

O módulo `/vendas` usa o histórico persistido para preencher dashboard, vendas, assinaturas, contratos, leads e reembolsos/cancelamentos. As configurações de cobrança são persistidas em `billing_settings` por academia por meio de `GET/PATCH /api/admin/billing-settings`, com prazos separados para Pix, cartão e boleto e telefone de suporte.

Para criação de cobranças, a Academy pode delegar ao workflow n8n `Ávila OS` configurando `N8N_PAYMENT_WEBHOOK_URL` com o webhook autenticado de cobrança e `N8N_WEBHOOK_TOKEN` com o segredo correspondente. Nesse modo, `POST /api/admin/payments/create` envia título, centavos, referência e e-mail ao n8n; sem as duas variáveis a rota falha fechada com `503` e não tenta chamar nenhum provedor diretamente.

`GET /api/admin/usage` recalcula o snapshot do dia somando bytes das gravações e anexos da própria academia antes de responder. O encerramento pode informar `durationSeconds`; o painel então calcula minutos acumulados por gravações prontas. Clientes que não informarem duração continuam contribuindo apenas com bytes.

O mesmo contrato comercial existe no adapter PostgreSQL/R2 opt-in. Os eventos são persistidos em `academy.payment_events` com payload JSONB e só ficam como `received` até um processador autorizado concluir a integração com o provedor de pagamentos.

O painel local do produtor fica em `/admin` e permite definir o limite do plano somente por armazenamento. A entrada aceita MB ou GB, converte o valor para bytes no backend, exibe a unidade legível e mostra percentual de uso. A visão geral calcula receita processada dos últimos 30 dias, alunos ativos, cursos publicados e vendas a partir dos dados persistidos. O mesmo painel cadastra e verifica domínios personalizados, consulta snapshots de uso e processa eventos recebidos.

Na seção **Aparência**, o nome, a cor principal, o tema, os logotipos/favicon e a identidade dos e-mails são persistidos por academia em `/api/admin/brand` e retornam em `/api/academy`, inclusive quando o aluno acessa a vitrine por um domínio verificado. URLs externas continuam aceitas, e os arquivos enviados pelo painel são validados e armazenados como objetos privados, servidos apenas pela marca do tenant. O envio efetivo dos e-mails depende de um provedor externo; o cadastro da identidade já está disponível localmente.

A interface local de treinamentos fica em `/training`: alunos consultam a agenda, registram presença, enviam feedback, consultam atividades e entregam respostas; produtores selecionam cursos, criam turmas, adicionam membros, agendam encontros e publicam atividades.

O adapter PostgreSQL/R2 oferece as mesmas rotas de turmas, encontros, presença e feedback quando `ACADEMY_STORAGE=postgres` está ativo.

O produtor revisa cada encontro pela tela de `/training`, atualiza seu status e vincula um replay concluído com `PATCH /api/sessions/:id/replay` informando `recordingId`. O aluno membro acessa `GET /api/student/sessions/:id/replay`; a matrícula na turma e o estado `ready` da gravação são verificados antes da entrega com HTTP Range.

O mesmo endpoint aceita `status` como `scheduled`, `live`, `finished` ou `cancelled`, permitindo sinalizar o ciclo do encontro para a agenda.

Atividades podem ser criadas pelo produtor em `POST /api/cohorts/:id/activities`, consultadas por membros em `GET /api/student/cohorts/:id/activities` e respondidas em `POST /api/student/activities/:id/submission`. As respostas são substituíveis pelo próprio aluno e ficam isoladas por academia. O contrato também funciona no adapter PostgreSQL/R2.
