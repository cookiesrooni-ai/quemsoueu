# Quem Sou Eu?

Aplicação web para organizar a brincadeira presencial de adivinhação: cada participante recebe um
personagem secreto, vê no celular os personagens de todos os outros — e **nunca** o próprio.
Perguntas, respostas e turnos acontecem ao vivo, fora do site.

- **Host**: entra com e-mail e senha (Supabase Auth), administra a biblioteca, cria salas, gera os
  links individuais, inicia/encerra/reinicia sorteios. Pode jogar sem saber quem é.
- **Convidado**: não tem conta. Abre o link individual, toca em "Entrar no jogo" e vê os cartões dos
  outros jogadores, com um cartão **?** para si mesmo.

Stack: Next.js 15 (App Router) · Supabase (PostgreSQL + Auth) · Vercel · Claude API (geração de personagens, opcional).

---

## 1. Como a identidade é protegida

Este é o requisito central do projeto. As garantias abaixo são aplicadas **no banco** e
reforçadas **no servidor**; o navegador nunca recebe a identidade do próprio jogador.

| Camada | Proteção |
|---|---|
| Tabelas | RLS ligado em **todas** as tabelas, **sem nenhuma política** (negação total) e todos os privilégios revogados de `anon` e `authenticated`. Nem a chave pública nem o login do host leem nenhuma tabela diretamente — nem mesmo `assignments` (quem é quem). |
| Funções do host (`admin_*`) | `SECURITY DEFINER`, verificam `is_host()` e se o host é dono da sala. **Nenhuma** delas lê a tabela de atribuições com nomes; o sorteio devolve só contagens. O painel mostra apenas "personagem sorteado: sim/não". |
| Funções do participante (`player_*`) | Executáveis **somente** pela `service_role` (servidor Next.js). `player_view` autentica pelo segredo de sessão e monta a resposta com `where p.id <> me.id` — a atribuição própria nunca é selecionada. |
| Link individual | Token aleatório de 256 bits; o banco guarda só o hash SHA-256. Ao tocar "Entrar no jogo" (POST — pré-visualizações do WhatsApp não gastam o link), o link é **vinculado ao aparelho**: o servidor grava um segredo de sessão (outros 256 bits, também só o hash no banco) num cookie `httpOnly`. A partir daí o token do link sozinho não dá acesso. |
| Revogar / regenerar | Revogar apaga token e sessão. Regenerar cria um token novo e derruba o aparelho antigo. |
| Modo surpresa | Personagens gerados por IA (ou da semente) no modo surpresa ficam `hidden`: o host vê apenas a contagem; nenhuma função administrativa devolve esses nomes. |
| Cabeçalhos | `Cache-Control: no-store` em `/play`, `/j`, `/admin`; `X-Frame-Options: DENY`; `Referrer-Policy: no-referrer`. |

### O que foi testado (`test/`)

- `test/db-security.test.mjs` — 15 testes no Postgres simulando exatamente o que a API do Supabase
  (PostgREST) faz em cada requisição (troca de papel + claims do JWT), **com os privilégios padrão
  permissivos do Supabase ligados**, para provar que a migração os fecha:
  anon/logado não leem nenhuma tabela; não executam `player_*`/`srv_*`; não-host é barrado;
  host não vê identidades em nenhuma resposta administrativa nem nomes do modo surpresa;
  `player_view` nunca contém a identidade própria; trocar o id, usar o segredo de outro, usar o token
  do link como segredo, segredo vazio/injeção → negado; link de uso único; revogar/regenerar;
  outro host não mexe na sala alheia; regras do sorteio (insuficientes, desativados, excluídos,
  categoria desativada, modo aleatório numa única categoria, modo "todas" incluindo categorias novas,
  mesmo nome em duas categorias não sai duas vezes).
- `test/e2e.mjs` — fluxo completo no navegador (Playwright) contra o app compilado + emulador da API
  Supabase: login, biblioteca, sala, links, entrada dos jogadores, sorteio, e verificação de que a
  identidade própria não aparece **no HTML, no payload RSC, em nenhuma resposta HTTP recebida pelo
  navegador, no localStorage/sessionStorage nem em cookies legíveis**; e ataques por requisição
  manipulada (cookie de outro jogador, token antigo, ids forjados, API do Supabase com a chave
  pública e com o JWT do host).

### Limites honestos do modelo de confiança

- **O host distribui os links.** Se ele abrir o link de outra pessoa antes dela, o link fica
  vinculado ao aparelho do host — e o dono legítimo verá "Link já utilizado", denunciando a
  situação. Da mesma forma, um participante "fantasma" criado pelo host aparece como cartão para
  todos. Ou seja: trapaça do host é **detectável**, não impossível.
- **Quem administra o projeto Supabase** (painel, SQL Editor, chave `service_role`) tem acesso
  total ao banco. Se você joga, não abra a tabela `assignments` no painel do Supabase.
- A chave `service_role` deve existir **apenas** nas variáveis de ambiente do servidor (Vercel).

---

## 2. Publicação (Supabase + Vercel)

### 2.1 Supabase

1. Crie um projeto em <https://supabase.com>.
2. **SQL Editor** → cole e execute, nesta ordem:
   1. `supabase/migrations/20261204000001_schema.sql`
   2. `supabase/seed.sql` (12 categorias iniciais + cerca de 300 personagens no modo surpresa)
   3. `supabase/migrations/20261208000001_turns_redraw_photos.sql` (ordem/vez, re-sorteio parcial, fotos)
   4. `supabase/migrations/20261222000001_notes_reset.sql` (anotações zeram quando o jogador recebe personagem novo)
   5. `supabase/migrations/20261222000002_scores.sql` (placar da sala)
   6. `supabase/migrations/20261223000001_online_mode.sql` (modo Online)
   7. `supabase/migrations/20261224000001_online_chat.sql` (modo Online em formato de conversa; só acrescenta)
   8. `supabase/migrations/20261224000002_online_last_player.sql` (Online: a partida só acaba quando o último acerta)
   9. `supabase/migrations/20261224000003_online_wait_answer.sql` (Online: pergunta sem resposta segura a vez)

   **Já tem o projeto publicado?** Rode no SQL Editor só os arquivos que ainda não rodou (eles não apagam dados).

   Alternativa com a CLI: `supabase link --project-ref <ref>` e `supabase db push`, depois rode o seed.
3. **Authentication → Sign In / Providers**: mantenha *Email* habilitado e **desative "Allow new users to sign up"**
   (o login é só para o host).
4. **Authentication → Users → Add user**: crie o usuário do host (e-mail + senha, marque *Auto Confirm*).
5. Promova esse usuário a host no **SQL Editor**:
   ```sql
   insert into public.hosts (user_id)
   select id from auth.users where email = 'seu-email@exemplo.com';
   ```
6. **Project Settings → API**: copie a *Project URL*, a chave **anon/publishable** e a chave **service_role/secret**.

### 2.2 Vercel

1. Suba este diretório para um repositório Git (GitHub, GitLab…).
2. Em <https://vercel.com/new>, importe o repositório (framework detectado: Next.js).
3. Em **Environment Variables**, configure:

   | Variável | Valor |
   |---|---|
   | `SUPABASE_URL` | Project URL |
   | `SUPABASE_ANON_KEY` | chave anon/publishable |
   | `SUPABASE_SERVICE_ROLE_KEY` | chave service_role/secret (**nunca** com prefixo `NEXT_PUBLIC_`) |
   | `ANTHROPIC_API_KEY` | opcional — habilita a geração por IA |
   | `AI_MODEL` | opcional — padrão `claude-opus-5-5` |
   | `WIKIMEDIA_USER_AGENT` | opcional — identificação enviada à Wikipédia na busca de fotos, ex.: `QuemSouEu/1.0 (seu-email@exemplo.com)` |

4. **Deploy**. Acesse `https://seu-app.vercel.app/login` e entre com o usuário host.

A chave da Anthropic é obtida em <https://console.anthropic.com> (*API Keys*). Sem ela, todo o resto funciona;
a aba "Gerar com IA" apenas mostra um aviso.

### 2.3 Desenvolvimento local

```bash
npm install
```

```bash
cp .env.example .env.local   # preencha com as chaves do seu projeto Supabase
```

```bash
npm run dev
```

---

## 3. Como jogar

1. Host: **Criar partida** → nome, máximo de participantes, modo de categorias:
   - **Todas** — todos os personagens ativos de todas as categorias ativas (categorias novas entram automaticamente);
   - **Selecionadas** — uma ou mais categorias escolhidas;
   - **Aleatória** — no sorteio o sistema escolhe uma categoria ativa com personagens suficientes.
2. Adicione os participantes (inclusive você, se for jogar), ajuste a **ordem das vezes** com ↑ ↓ e use **Copiar link** (no celular abre o
   compartilhamento) para mandar a cada pessoa **o seu** link.
3. Opcional: em "Excluir personagens desta partida", tire nomes específicos só desta sala.
4. **Iniciar sorteio**. O sistema confere se há personagens suficientes, sorteia sem repetir e grava no banco.
   A configuração fica travada; para mudar, use **Reiniciar** (apaga o sorteio, mantém os links).
5. Cada jogador vê os cartões dos outros (com foto pequena do personagem) e um **?** para si, na ordem definida.
   No topo aparece **em destaque de quem é a vez**: o número na ordem, nome, personagem e foto (começa no nº 1).
   Cada jogador acompanha no próprio celular: ao fim de cada vez, cada um toca em **Próximo**
   (ou toca no cartão de alguém para destacá-lo). Isso muda só aquele aparelho, então ninguém pula a vez de ninguém.
   Se o host usar **Passar a vez** / **Dar a vez** no painel, todos os celulares se ajustam sozinhos.
   Na própria vez, o jogador anota as perguntas que fez (✔ Sim / ✘ Não / ? Talvez), vê um resumo
   ("Eu sou… / Eu não sou…") e um campo de palpite. As anotações ficam **só no celular dele** e recomeçam sempre que ele recebe um personagem novo
   (novo sorteio ou "Sortear novamente" para ele);
   fora da vez, ficam no botão **📝 Minhas perguntas**.
6. **Sortear novamente só alguns**: durante a partida, marque um ou mais participantes (ou use
   **Sortear de novo** na linha da pessoa). Só eles recebem personagem novo, diferente do anterior e dos
   que estão em jogo; os demais continuam iguais. Dá para adicionar alguém no meio da partida e sortear só para essa pessoa.
7. **Placar:** quando alguém descobre o próprio personagem, o host toca em **🏆 Acertou!** na linha da pessoa
   (1º a acertar = 3 pontos, 2º = 2, demais = 1; **desfazer** corrige engano). Todos veem o aviso, as medalhas e o
   **Placar da sala**, que soma todas as partidas. Só quem acertou passa a ver o próprio personagem ("você era…").
   **↺ Nova partida** sorteia personagens novos para todos mantendo o placar; **Zerar placar** recomeça a contagem.
8. **Encerrar partida** ao final.

### Modo Online

Ao criar a sala (ou na Configuração, antes do sorteio) o host escolhe **🏠 Offline** (todos juntos, como acima)
ou **🌐 Online** (cada um no seu celular) e o tempo de cada vez (padrão 1min30).

- A vez é a mesma para todos e controlada pelo servidor: passa quando o jogador toca **Passar a vez** ou quando
  o tempo acaba. Quem já acertou é pulado.
- Na sua vez, o jogador escolhe **uma** ação: **❓ Fazer pergunta** ou **💡 Dar palpite**.
- Pergunta: os outros veem o personagem de quem pergunta e respondem **Sim / Não / Talvez** (podem trocar até a
  vez acabar). Só quem perguntou vê os percentuais; o histórico "Minhas perguntas" fica salvo.
- Palpite: o jogo confere (ignora acentos e maiúsculas, aceita só o sobrenome) e os outros confirmam
  **Está certo / Está errado** — vale a maioria (sem votos em 45 s, vale a conferência do jogo).
  Acerto vai para o placar (3/2/1) e só então o jogador vê quem era.
- A tela do Online é uma **conversa**: perguntas e palpites em balões, com a mini foto do personagem de quem
  perguntou (toque para ampliar). Nas suas perguntas aparece quem respondeu o quê; nas dos outros, só a sua resposta.
- **📋 Minha ficha**: as suas perguntas respondidas viram pistas (✔ Sou / ✘ Não sou / ? Talvez), corrigíveis com um
  toque (as correções ficam no aparelho).
- Tempo da vez pode ser "Sem limite". Se o tempo acaba e ninguém respondeu a pergunta da vez, o relógio recomeça
  e a vez continua com quem perguntou (até alguém responder ou a pessoa tocar em "Passar a vez").
- Checkpoint da versão anterior: branch `checkpoint-antes-chat-online`. **Reiniciar** permite jogar outra rodada com as mesmas pessoas.

Se alguém trocar de celular ou perder o acesso: **Novo link** (o aparelho antigo perde o acesso).
Para tirar alguém: **Revogar** ou **Remover**.

---

## 4. Manutenção e cadastro de personagens

### Fotos dos personagens

As fotos vêm da Wikipédia (pt, depois en) e são buscadas **no servidor**: automaticamente quando um
personagem é sorteado, ou de uma vez em **Biblioteca → categoria → 📷 Buscar fotos** (o navegador recebe só
contagens, então os personagens surpresa continuam surpresa). Só imagens de `upload.wikimedia.org` são aceitas.
Se a foto vier errada ou não for encontrada, clique em **Foto** na linha do personagem: cole outro endereço
(https://…), deixe vazio para ficar sem foto, ou **Buscar automaticamente** para tentar de novo.
Sem foto, aparecem as iniciais. A foto só é aceita quando o título da página na Wikipédia corresponde ao nome.

Para apagar todas as fotos e buscar de novo (por exemplo, após uma correção na busca), rode no SQL Editor:
`update public.characters set image_url = null, image_checked_at = null;` O jogador nunca recebe a foto do próprio personagem.

Tudo em **Biblioteca** (somente o host):

- **Categorias**: criar (`+ Nova`), editar nome e "descrição para a IA", ativar/desativar (categorias
  inativas não entram em nenhum sorteio), excluir (apaga os personagens da categoria; bloqueado se houver
  partida em andamento usando-a).
- **Personagens**: adicionar um a um, editar, excluir, ativar/desativar (individual ou em massa,
  marcando as caixas), pesquisar numa categoria ou em toda a biblioteca ("Todas").
- **Importar lista**: cole um nome por linha (ou separados por `;`). Duplicados — ignorando acentos,
  maiúsculas e espaços extras — são descartados e informados.
- **✨ Gerar com IA**: escolha 50, 100, 200 ou 500 e o modo:
  - **🎁 Surpresa** — os nomes vão direto para a biblioteca **sem aparecer na tela** (ideal se você joga).
  - **👀 Revisão** — a lista aparece; clique num nome para editar, `×` para remover, e **Aprovar e salvar**.

  A geração roda no servidor (rota `/api/admin/ai`), em lotes de 100, sempre enviando ao modelo os nomes já
  existentes na categoria para evitar repetições; o banco ainda bloqueia duplicados. Os nomes vêm do
  conhecimento do modelo e **não são pesquisados nem verificados na internet**; a origem fica registrada
  como "gerado por IA".
- **Personagens surpresa** (da semente ou da IA no modo surpresa): a categoria mostra só a contagem, com
  ações em massa: *Ativar todos*, *Desativar todos*, *Excluir todos* e *Revelar nomes* (torna-os
  visíveis e editáveis — irreversível).

### Outras tarefas

- **Adicionar outro host**: crie o usuário no Supabase Auth e rode o `insert into public.hosts ...` acima.
- **Backup**: Supabase → Database → Backups (ou `pg_dump`). A biblioteca fica nas tabelas `categories` e `characters`.
- **Alterar o banco**: crie um novo arquivo em `supabase/migrations/`. Qualquer função nova deve ter
  `revoke execute ... from public, anon, authenticated` e conceder explicitamente só o necessário
  (a migração já altera os *default privileges* para que objetos novos nasçam fechados).
- **Rodar os testes** (requer PostgreSQL 16 local e Chromium/Playwright):
  ```bash
  npm run test:db
  ```
  ```bash
  npm run build && npm run test:e2e
  ```

---

## 5. Estrutura

```
supabase/migrations/…_schema.sql   tabelas, RLS, funções RPC, privilégios
supabase/seed.sql                  categorias e personagens iniciais
app/page.tsx                       tela inicial
app/login/                         login do host
app/admin/                         painel do host (salas, sala, biblioteca, IA)
app/api/admin/ai/route.ts          geração por IA (servidor)
app/j/[token]/                     entrada pelo link individual (vincula o aparelho)
app/play/[pid]/                    tela do participante
lib/                               clientes Supabase, autenticação, IA
test/                              testes de segurança e ponta a ponta
```
