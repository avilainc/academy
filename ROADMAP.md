# Roadmap do Ávila Academy

## 1. Estúdio local — implementado

- Seleção da marca por domínio local, com Abraão e uma segunda academia de demonstração.
- Captura de câmera, tela, composição de tela com câmera ou áudio.
- Rascunho associado a curso, módulo e título, reprodução e download.

## 2. Piloto com persistência e contas — em andamento

- Implementado o cliente OIDC/PKCE e a autorização de produtores por subject, com separação de sessões de produtor, administrador e aluno. A associação de membros agora pode ser persistida por academia no painel, com as variáveis de ambiente mantidas como bootstrap/fallback. A validação de conta real continua dependendo da publicação e das credenciais de produção.
- Banco academy_db provisionado no PostgreSQL 18 do applications. Esquema de academias, domínios, membros, cursos, módulos, aulas, matrículas, progresso, anexos e referências de mídia aplicado, com RLS e chaves compostas por academia verificadas. Implementados pool, repositórios PostgreSQL de cursos, módulos, aulas, matrículas, progresso, anexos e upload retomável, além do adapter HTTP opt-in (`ACADEMY_STORAGE=postgres`) com objetos privados no R2 ou no adapter de arquivos local. O HTTP agora resolve somente domínios personalizados verificados, com token TXT e isolamento por academia. Criado o migrador local idempotente `npm run migrate:postgres`, que transfere configurações, membros OIDC, turmas, encontros, presença, feedback, atividades, entregas, limites, snapshots e eventos comerciais sem remover a origem. A suíte PostgreSQL real confirmou a migração repetida e o isolamento; permanece pendente executar a transferência de uma cópia real de dados quando ela for fornecida e validar o fluxo com usuários reais.
- Implementado catálogo de cursos, descrições, módulos ordenados e aulas vinculadas a gravações concluídas, com edição de nomes. Implementada importação de vídeos/áudios existentes como rascunhos, com revisão e envio pelo fluxo existente. Implementados anexos por aula com upload, download, remoção e verificação de matrícula/publicação para alunos.
- Implementados salvamento incremental em IndexedDB, recuperação de trechos parciais e envio opcional durante a captura com retomada, validação de finalização e criação idempotente. Os workers SQLite e PostgreSQL/R2 processam filas, validam hashes e podem transcodificar com FFmpeg quando `MEDIA_TRANSCODE=true`. Adicionado `npm run objects:orphans`, com varredura por tenant em modo simulação e remoção explícita apenas mediante `CLEANUP_ORPHANS=1`.
- Implementadas pausa, retomada, prévia antes da captura, encerramento da prévia com liberação de dispositivos, indicador do nível do microfone e seleção manual de câmera/microfone.
- Aceite: o Abraão consegue gravar em um computador e revisar em outro. Um produtor da academia de teste só acessa os próprios cursos e arquivos.

## 3. Publicação e área do aluno

- Implementados estado publicado/rascunho, matrícula manual por subject OIDC, revogação/reativação e autorização de mídia por matrícula e academia. Implementados anexos autorizados por matrícula e publicação. Pendente validação com contas reais.
- Implementados área do aluno em /aluno, cursos com módulos/aulas publicadas, progresso persistente por aula e retomada da posição. A vitrine agora mostra percentual por curso, agrupamento por módulo e navegação anterior/próxima aula. Trilhas editoriais conectam cursos diferentes com ordenação persistida por academia.
- A vitrine agora usa templates por academia (`grid` com cards ou `list` compacta) e tema claro/escuro, mantendo catálogo, matrícula e progresso independentes do layout. As escolhas podem ser feitas no painel administrativo e são persistidas no registro da academia em SQLite ou PostgreSQL, com variáveis de ambiente apenas como valor inicial.
- Implementada persistência do nome, cor, URLs ou arquivos de logotipo/favicon e identidade de e-mail da academia em SQLite e PostgreSQL, refletida na marca pública e configurável pelo painel. O cadastro, a verificação TXT e a resolução de domínio personalizado funcionam nos dois adapters. O envio efetivo usa o adaptador configurado em `EMAIL_PROVIDER_URL`.
- Aceite: um aluno convidado acessa seu curso no domínio do produtor, retoma a aula e perde o acesso quando a matrícula é revogada.

## 4. Treinamentos e mentorias

- Criado o schema PostgreSQL `002-training-commercial.sql` para turmas com calendário, membros, encontros ao vivo, presença e feedback do mentor, com RLS por academia. A aplicação das tabelas é integrada ao provisionador local e repetível.
- Implementadas no piloto SQLite as rotas e a interface `/training` para turmas, membros, encontros, presença, feedback e atividades com entrega de respostas, com autorização por produtor e membro ativo. Criado também o adapter equivalente no modo PostgreSQL/R2 para todas essas entidades.
- Implementado vínculo de gravação concluída ao encontro, replay privado para membros da turma e ciclo de status (`scheduled`, `live`, `finished`, `cancelled`), com HTTP Range nos dois backends. A integração LiveKit agora delega criação de sala e emissão de token ao n8n por `POST /api/sessions/:id/room` e `POST /api/sessions/:id/room-token`, com autorização de membro e falha fechada quando o workflow não está configurado.
- Aceite: o mentor agenda um encontro, revisa a gravação e libera o replay para a turma escolhida.

## 5. Operação comercial

- Implementados no piloto SQLite endpoints protegidos para limite de armazenamento em MB/GB, consulta de uso e recebimento idempotente de eventos de pagamento (`/api/admin/limits`, `/api/admin/usage` e `/api/webhooks/payments`). O schema PostgreSQL 002 prepara os mesmos dados para a migração; a coluna legada de minutos permanece apenas para compatibilidade de dados, sem ser oferecida como limite comercial.
- Implementado o adapter PostgreSQL/R2 para limites, uso e eventos de pagamento idempotentes, equivalente às rotas SQLite. O endpoint de uso recalcula diariamente bytes e minutos quando a gravação informa `durationSeconds`. Implementado também o processador local de estados (`processed`/`ignored`), o painel `/admin` e a delegação de criação de cobrança ao workflow n8n `Ávila OS`. A credencial dedicada da Academy já está associada ao webhook no n8n e o `.env` local está configurado; falta apenas validar uma cobrança de ponta a ponta quando houver uma compra de teste autorizada.
- O módulo `/vendas` usa eventos persistidos para vendas e registros próprios para assinaturas, contratos, leads, afiliados e reembolsos/cancelamentos em PostgreSQL e SQLite. As telas comerciais têm filtros, exportação CSV e criação de registros, além das configurações de cobrança por academia em `/api/admin/billing-settings`.
- Criada cópia inicial do PostgreSQL e validada restauração em banco descartável, incluindo testes de isolamento. Adicionados `npm run backup:local`, `npm run backup:verify`, `npm run backup:postgres` e `npm run backup:postgres:verify`, com manifesto SHA-256 e armazenamento externo R2. O backup atual foi baixado, verificado e restaurado automaticamente em banco descartável até a migration 007; o banco temporário foi removido e os timers de produção permanecem ativos.
- A fila assíncrona de mídia agora é exibida no painel administrativo com estado, tentativas e erro do worker, permitindo acompanhar a transcodificação por academia.
- Aceite: ativar uma segunda marca e acompanhar matrículas, custos de mídia e disponibilidade por academia.
