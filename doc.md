# MacaCall — Documentação do projeto

> **Este arquivo deve ser atualizado sempre que houver uma mudança relevante.**
> Leia antes de mexer no código.

## O que é

"Discord 2" pessoal do dono e dos amigos: **um servidor só**, canais de texto
e de voz fixos, compartilhamento de tela em alta qualidade. **Sem conta e sem
banco de dados**: a pessoa digita um nome e entra. Prioridades declaradas
pelo dono: **qualidade do áudio, qualidade da transmissão de tela e fluidez
do app** -- o resto é secundário.

## Histórico importante

- Até dez/2026 o app era um clone completo do Discord em cima do Supabase
  (vários "bandos", cargos, DMs, amigos, contas). O projeto Supabase parou de
  responder (fora da conta conectada, provavelmente pausado) e o site ficou
  travado em "fetch failed". O dono decidiu **tirar o banco**: tudo foi
  refeito em cima só do LiveKit. O código antigo está no histórico do git
  (commit `156b176` e anteriores) se algum dia precisar.

## Stack

- **Next.js 16** (App Router). Só uma página (`/`) renderizada 100% no
  navegador (`AppEntry` → `dynamic(..., { ssr: false })`) e uma rota de API.
- **LiveKit próprio** (desde 14/12/2026; antes era LiveKit Cloud, que
  estourou a cota grátis): voz, vídeo, tela **e** o "servidor" (presença +
  chat). Roda numa VM da Oracle com Docker, config em `server/livekit/`
  (`install.sh` + `docker-compose.yml`: `livekit-server` + Caddy pro
  HTTPS/WSS, rede host, mídia numa porta UDP só 7882, fallback TCP 7881,
  TURN UDP 3478). Domínio padrão `<ip>.sslip.io` (sem precisar comprar).
  Env vars na Vercel: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
  O servidor só repassa (SFU), não recodifica: 4K/60 e áudio estéreo passam
  iguais; o limite é a banda da VM. O **Krisp** (supressão de ruído) só
  existia no Cloud e foi trocado por filtros que rodam no cliente (ver
  "Supressão de ruído do mic" abaixo).
- **Tailwind CSS v4** (tokens em `src/app/globals.css`), **lucide-react**.
- Deploy: Vercel, projeto `macacall`, push na `master` publica sozinho.
- **App desktop (Windows)**: pasta `desktop/`, Electron apontando pro site.

## Convenções de trabalho

- **Commitar e pushar direto na `master`** (instrução do dono). Nunca colocar
  o nome do Claude em commit (autor, co-author ou mensagem).
- Antes de commitar: `npm install`, `npx eslint src`, `npx tsc --noEmit -p .`
  (ignorar o erro pré-existente de `LayoutProps`), `npx next build`.
- `git fetch origin master` + rebase antes de pushar.

## Como funciona sem banco

- **Identidade** (`lib/identity.ts`): um UUID aleatório gerado uma vez por
  navegador (`macacall-id`) + o nome digitado (`macacall-name`), ambos no
  localStorage. Limpar o navegador = vira outra pessoa (sem perda real, não
  tem nada salvo no servidor).
- **Canais** (`lib/rooms.ts`): fixos no código (`TEXT_CHANNELS`,
  `VOICE_CHANNELS`). Hoje: texto `#geral`; voz "Call", "Partido PB" e
  "Castigo do Pedrão" (nomes escolhidos pelo dono). Canal de voz = sala do LiveKit com o mesmo slug.
- **Token** (`app/api/livekit/token/route.ts`): exige a senha do servidor
  (abaixo), aceita só o lobby ou um canal de voz conhecido, valida nome e
  UUID, rate limit por IP em memória.
- **Senha do servidor (19/12, pedido do dono)** (`lib/serverAuth.ts` no
  servidor, `lib/serverPassword.ts` no navegador): antes do nome aparece a
  tela "Senha do servidor" (`PasswordGate` em `MacaCallApp.tsx`), que confere
  em `POST /api/auth` e guarda no localStorage (`macacall-server-password`;
  desktop igual, ele carrega o site). A senha vai no cabeçalho
  `x-macacall-password` (`encodeURIComponent`, por causa de acento) no token
  e no `/api/stremio-proxy`. O valor fica **só** na variável `SERVER_PASSWORD`
  da Vercel (Production) -- o repo é público, nunca pôr no código. Sem a
  variável o servidor recusa tudo (503 `no-password`, fechado e não aberto).
  Comparação em tempo constante (SHA-256 + `timingSafeEqual`); 10 senhas
  erradas por IP em 15 min = 429 (em memória, por instância). Se a senha
  mudar, o próximo token dá 401 `password`, a salva é apagada e o evento
  `macacall:password-required` volta o app pra tela de senha. Quem já está
  na call segue até reconectar (token vale 12 h). `/api/health` continua
  aberto (não dá acesso a nada). Mudar a senha = editar a variável e fazer
  Redeploy.
- **Lobby** (`components/LobbyProvider.tsx`): todo mundo com o site aberto
  fica numa sala invisível `macacall-lobby` (sem mídia, `autoSubscribe:
  false`). Dela vêm:
  - **membros online** = participantes do lobby;
  - **quem está em qual canal de voz**, mudo, ensurdecido, ao vivo =
    atributos do participante (`voice`, `mic`, `deaf`, `sharing`), setados
    por `PresenceSync`/`SharePresenceSync` em `MacaCallApp.tsx`. Atualiza na
    hora pros outros, sem polling;
  - **chat de texto** = text streams do LiveKit (tópico `mc-chat`). O
    receptor confere que `from` == identity de quem mandou.
  - **Histórico**: cada navegador guarda as últimas 150 mensagens por canal
    no localStorage; quando alguém entra no lobby, quem está online há mais
    tempo manda o histórico só pra ele (tópico `mc-history`). Se ninguém
    online tiver o histórico, ele não aparece. Sem banco, é o limite.
  - **Arquivos e prints** (`lib/attachments.ts`, `ChatAttachment.tsx`):
    botão de clipe, arrastar e soltar no canal, ou Ctrl+V de print. Até 10 MB
    por arquivo. A mensagem leva `file {id,name,size,mime}` pelo `mc-chat` e
    os bytes vão por byte stream (tópico `mc-file`, atributo `fileId`) na
    conexão do lobby, nunca na da call. Quem recebe guarda o Blob no
    IndexedDB (`macacall`/`files`) e mostra prévia (imagem abre em tela
    cheia ao clicar) ou cartão de download. **Só quem está online na hora
    recebe**: o histórico repassa só a mensagem, então quem chega depois vê
    "não disponível". Sem servidor de arquivos de propósito.
    Anexar (clipe, arrastar ou Ctrl+V) só põe o arquivo numa prévia acima da
    caixa (dá pra tirar no X e escrever junto); vai no Enter. Vários anexos
    = uma mensagem por anexo, o texto vai no primeiro.
  - **Responder / Editar / Apagar**: 3 pontinhos no hover da mensagem.
    Responder guarda em `replyTo` uma cópia curta da original (nome, texto),
    mostrada em cima da mensagem; clique pula pra original. Editar e apagar
    vão pelo tópico `mc-edit` (`{kind:"edit"|"delete", channel, id}`) e só
    valem se `from` da mensagem == identity de quem mandou o evento. Editada
    ganha `editedAt` "(editado)"; apagada vira lápide (`deleted: true`, sem
    texto/anexo, escondida) pra o histórico de quem estava offline não
    ressuscitar: no `merge`, a versão apagada ou com `editedAt` maior vence.
    Seta pra cima com a caixa vazia edita a última mensagem sua; Shift ao
    apagar pula a confirmação.
    Botão direito na mensagem abre o mesmo menu na posição do mouse (menos
    em link, imagem, texto selecionado ou edição, que ficam com o menu do
    navegador).
    O menu é sempre um portal `fixed` posicionado no `useLayoutEffect`: abre
    pra cima quando não cabe embaixo e nunca sai pelas bordas.
  - **Menção com @** (`lib/mentions.ts`): digitar @ abre a lista de quem
    está online (+ @todos). Ao enviar, `findMentions` vê quais "@Nome" de
    gente online estão no texto e manda `mentions:[{id,name}]` /
    `mentionAll`. Quem foi marcado vê a mensagem com faixa amarela, ouve o
    som `mention` e, se a janela não estiver em foco, recebe notificação do
    sistema (no desktop precisa do `app.setAppUserModelId`). A permissão de
    notificação é pedida no primeiro foco na caixa de texto.
  - **Imagem no chat**: botão direito abre Copiar (vira PNG; no desktop vai
    pelo clipboard do Windows via IPC `clipboard-write-image`, porque o
    Electron negava a permissão `clipboard-sanitized-write`, agora liberada
    também), Salvar e Abrir. O Electron não tem menu nativo.
  - **Rolagem**: a lista fica "grudada no fim" (`stickRef`, ligado quando
    está a menos de 60 px do fim). Mensagem nova ou anexo que carregou
    depois (ResizeObserver no conteúdo) rolam até o fim; mensagem sua sempre
    rola. Se você subiu pra ler, não puxa.
- **Ordem dos providers importa**: `LobbyProvider` > `CallProvider` >
  `AppShell`. O `CallProvider` troca a árvore dos filhos ao entrar/sair da
  call (embrulha em `<LiveKitRoom>`), o que **remonta** tudo abaixo dele --
  por isso canal selecionado, chat e conexão do lobby ficam no
  `LobbyProvider`, acima.
- O lobby reconecta sozinho e reaplica a presença ao reconectar. Cada
  retentativa usa uma **Room nova** (a antiga é desmontada pela cleanup do
  efeito), com espera crescente 3s, 6s, 12s... até 60s (zera ao conectar).
  Timeout via `websocketTimeout`/`peerConnectionTimeout` do SDK, não
  `Promise.race`. Se o Chrome responder "Cannot create so many
  PeerConnections", a página recarrega (no máx. 1x a cada 2 min).

## Voz e tela (LiveKit)

- **Duas telas por pessoa** (`lib/screenShare.ts`): a principal vem do
  `setScreenShareEnabled` (leva o áudio da transmissão); a segunda é
  publicada à mão com nome `screen-2`, só vídeo, mesmas configurações. Como
  `getTrackPublication(ScreenShare)` devolve só a primeira, tudo procura por
  nome (`primaryScreenPub`/`secondScreenPub`); nunca usar
  `setScreenShareEnabled(false)` (pode parar a errada): `stopAllScreens`.
  Parar a principal com a segunda rolando promove a segunda (republica).
  Assistir é por tela: chave `identity` (principal + áudio) ou
  `identity#2` (`screenWatchKey`). Cada tela custa um encode a mais no PC de
  quem transmite.
- **Cinema** (`CinemaButton.tsx`, `startCinema` em `lib/screenShare.ts`):
  botão de claquete na barra da call. Transmite a janela escolhida (o
  Stremio) como tela principal com nome `cinema`: 1080p 30 fps, Movimento,
  som ligado, teto de 8 Mbps (tela comum 1080p30 é 5). Quem está na call
  assiste direto (ScreenWatchManager assina tela e som do cinema sem clicar),
  e o cinema vai pro destaque. Presença `sharing: "2"` = cinema (badge verde
  "Cinema" na lista). Só quem criou controla, pelo próprio Stremio; um
  cinema por vez (o botão some pros outros enquanto alguém passa filme).
  Som do Cinema por janela começa em 20% (16/12, `watchCinemaVolumes` em
  `lib/volumes.ts`): quando alguém publica a tela `cinema`, o som da tela
  dessa pessoa vai pra 20% (`CINEMA_START_VOLUME`); mexer no volume durante
  o Cinema fica só na memória (`cinemaVolumes`), não grava por cima do volume
  salvo da tela normal dela; quando o Cinema para, volta pro salvo. Voz da
  call não é tocada.
  Mouse some (16/12): com o mouse parado 2 s em cima do quadro do Cinema
  (fora da miniatura), cursor, nome e botões somem, igual tela cheia; mexer
  ou clicar volta, sair de cima volta (`autoHide` no tile do `CallStage`).
- **Cinema integrado / Watch Party** (principal; o de cima é o fallback
  "Compartilhar janela do Stremio", pra torrent P2P local). O botão de claquete
  (`CinemaButton`) abre o `CinemaPanel` (busca -> episódio -> stream/legendas;
  aba Addons). Todo mundo toca o mesmo link no próprio `<video>`
  (`CinemaPlayer`, dentro do `CallStage`, toma o destaque), sincronizado:
  - **Addons** (`lib/stremio.ts`): lista de `manifest.json` no localStorage
    (`macacall-stremio-addons-v4`), com `DEFAULT_ADDONS` (Cinemeta, OpenSubtitles v3 Pro, FenixFlix; FrostStream está "desativado" pelo dono e o OpenSubtitles legado `strem.io/stremio/v1` devolve HTML, ambos fora) já instalados; mudar a lista padrão exige subir o sufixo da chave. Busca em
    `catalog/{type}/{id}/search=`, episódios em `meta/series`, streams em
    `stream/{type}/{id}` e legendas em `subtitles/{type}/{id}` de todos os
    addons que declaram o recurso (`idPrefixes` só vale pra ids, **não** pra
    catálogo -- bug já corrigido). **Busca do catálogo (16/12):** todos os addons ao
    mesmo tempo, com resultado parcial (`onUpdate`) -- o primeiro que responde
    já aparece; cada addon tem prazo de 12 s (`CATALOG_DEADLINE_MS`, manifest +
    catálogo, direto + proxy) e quem passa conta como falha ("Sem resposta
    de: X") em vez de prender a tela em "Buscando..." (antes esperava o mais
    lento, até 30 s direto + 40 s proxy). Resultado em cache na memória por
    URL; manifests guardados no localStorage por 1 dia
    (`macacall-stremio-manifests-v1`, atualizados por trás) e hosts que
    precisam de proxy também (`macacall-stremio-proxy-hosts-v1`). Debounce 300 ms. Só stream `http(s)` toca (`.m3u8` via
    `hls.js`); `infoHash` (torrent) aparece só como aviso; `proxyHeaders` é
    descartado (o `<video>` não manda cabeçalho). `http://` puro é bloqueado
    pelo navegador numa página https (UI marca).
  - **CORS**: chamada direta primeiro; se falhar, o host vai pra
    `/api/stremio-proxy?url=` (`app/api/stremio-proxy/route.ts`): só GET,
    JSON/texto até 5 MB, bloqueia IP privado/localhost (SSRF), rate limit,
    não guarda nada. Vídeo **nunca** passa por ele (stream e hls.js vão
    direto, então o host do vídeo precisa mandar CORS pro `.m3u8`).
  - **Sync** (`hooks/useCinemaSync.ts`, `CinemaProvider` dentro da
    `<LiveKitRoom>`): data packets reliable, tópico `mc-cinema`, mensagens
    `state` (estado completo) e `hello`. Host manda heartbeat a cada 4 s
    tocando; quem entra manda `hello` e o host responde; host saiu -> menor
    identity assume. Quem pode mandar: host sempre; os outros só se
    `allowEveryoneControl` (padrão ligado; só o host muda). Tudo que chega é
    validado (`sanitizeCinemaState`, só URL http/https). Sem Room Metadata
    (cliente não pode escrever nele sem API de servidor). Receptor corrige
    deriva: >1,2 s pula, 0,25-1,2 s ajusta `playbackRate` ±5%. Volume, legenda (SRT->VTT local) e faixa de áudio (hls.js /
    `audioTracks`) são só de quem assiste.
  - **Volume começa em 20%** (16/12, pedido do dono; igual ao YouTube):
    `START_VOLUME = 0.2` no `CinemaPlayer`. Cada stream novo remonta o
    player, então começa em 20% de novo; mudar vale só pra você e não é
    salvo. Desmutar com a barra em 0 volta pros 20%.
  - **Mouse some** (16/12, igual ao YouTube): 2,5 s parado em cima do vídeo
    tocando some o cursor e os controles; mexer ou clicar volta. Não some
    pausado, com o aviso de clique na tela ou com menu de legenda/áudio aberto.
  - **Robustez do sync (dez/2026, bugs do "às vezes não funciona"):**
    - `updatedAt` é sempre do relógio LOCAL: ao receber, vira `Date.now() -
      150 ms`. Antes comparava o relógio de quem mandou com o de quem recebe,
      e PC com relógio torto pulava o vídeo a cada heartbeat.
    - Host que cai e reconecta (o `rejoin` do CallProvider remonta o
      CinemaProvider e zera o estado) manda `hello`; quem está assistindo
      responde com o estado e `hostIdentity` = ele, e ele aceita estado que o
      nomeia host. `ownerIdentity` (quem criou) sobrevive à eleição: quando
      quem criou volta, o host atual devolve o controle.
    - Não pula enquanto carrega (`seeking`/`readyState < 3`, ou BUFFERING no
      YouTube) nem nos 6 s depois de um pulo, salvo diferença >= 8 s (cena
      nova) ou pausado. Ao voltar a tocar, re-sincroniza uma vez. Evita o loop
      pula -> carrega -> pula de quem tem internet lenta.
    - Play/pause sem tempo: o host usa o próprio player; os outros usam o
      tempo da sala (`roomTime`), pra quem está atrasado não puxar todos.
    - Pacote reliable do LiveKit tem limite de 15 KiB: `encodeState` corta
      legendas até caber em 14 000 bytes; se nem assim, ou se o envio falhar
      duas vezes, `syncError` aparece pra quem controla.
  - **Cinema na grade (dez/2026):** o player do Cinema é mais um quadro
    (`CINEMA_KEY` em `stageItems`, o primeiro; destaque padrão enquanto
    ativo). Dá pra clicar em outra tela pra destacar, ir pra grade (botão de
    grade ao lado da setinha, porque o clique no player é dos controles) e
    clicar no Cinema pra voltar. O player NUNCA troca de lugar no DOM (mover
    um `<video>`/iframe recarrega o filme): fica montado uma vez numa camada
    `absolute` do palco e é posicionado por cima do `CinemaSlot` (medido a
    cada render + ResizeObserver + scroll). Sem slot visível (faixa
    escondida) fica oculto e tocando. Os avisos vermelhos (alguém não
    conseguiu tocar / falha de sync) têm X; fechado fica fechado até mudar
    quem falhou.

- **Catálogo estilo streaming (19/12, pedido do dono, aprovado em prévia)**
  (`components/CinemaCatalog.tsx`, `lib/cinemaCatalog.ts`): a aba Assistir do
  `CinemaPanel` virou um modal grande (até 1280 px, 92vh) com destaque no topo
  (fundo, título, nota, ano, duração, gêneros, sinopse, Assistir / Mais
  informações, 5 bolinhas pra trocar), fileiras rolando pro lado (Continuar
  assistindo, catálogos dos outros addons primeiro, depois Filmes/Séries em
  alta do Cinemeta e fileiras de gênero sorteadas, ver abaixo, via
  `catalog/{tipo}/top/genre=X`), prévia ao parar o mouse 450 ms
  num pôster (portal, presa dentro do catálogo, some ao rolar) e tela do título
  (fundo, Assistir/Continuar, Trailer com som, sinopse, elenco, direção,
  gêneros; série com temporadas e episódios com imagem, data e sinopse, "parou
  aqui"). Busca no topo troca as fileiras por uma grade (mesmo `searchCatalog`).
  **Busca mistura filmes e séries (21/12):** `rankResults` intercala os dois
  tipos e ordena pelo mais parecido com a busca (igual > começa com > tem todas
  as palavras > resto). Antes vinham todos os filmes primeiro e o Cinemeta
  devolve 20 filmes pra "Death Note" (vários sem relação), então o anime
  (série) ficava lá no fim e parecia sumido. Abas nos resultados: Tudo /
  Filmes / Séries e animes (anime no Cinemeta é `series`, não tem tipo próprio).
  Escolher filme/episódio vai pros streams como antes; "Voltar" dos streams
  reabre o catálogo na tela do título (`step.detail` -> `initialDetail`).
  **Categorias (26/12, pedido do dono):** dá pra escolher um gênero sem saber
  o título (pra ter ideia do que ver): botão "Categorias" no topo (abre a
  lista) e "Ver tudo" nas fileiras de gênero. Não tem bloco de categorias na
  página inicial (o dono pediu pra tirar: o botão do topo já basta). A lista vem dos
  manifests dos addons instalados (`loadCategories` em `lib/cinemaCatalog.ts`):
  catálogos de filme/série com filtro `genre` (no Cinemeta, "Popular" de filmes
  tem 19 gêneros e de séries 22; o catálogo "New" usa anos no `genre` e fica
  fora). Mesmo gênero em filme e série vira uma categoria só, traduzida pelo
  `GENRE_PT`. Anime no Cinemeta é série com Animation, por isso a categoria se
  chama "Animação e animes". O FenixFlix não tem filtro de gênero. Tela da
  categoria (`CategoryView`): filmes e séries intercalados (mais populares
  primeiro), abas Tudo / Filmes / Séries e animes (mesmo `ResultsGrid` da
  busca), mais páginas ao rolar (`skip`, página do Cinemeta = 50; também tem
  botão "Carregar mais"). Escolher categoria limpa a busca e digitar na busca
  tira a categoria (um filtro por vez). Addon novo com filtro de gênero entra
  sozinho na lista.
  **Página inicial muda a cada abertura (26/12, pedido do dono):** o destaque
  sorteia 5 entre os 20 primeiros da 1ª fileira e as fileiras de gênero são 6
  sorteadas de `GENRE_POOL` (filme ou série), cada uma de uma das 2 primeiras
  páginas do Cinemeta e embaralhada, intercaladas com as fileiras fixas
  (Populares, Recentes, em alta), que também vêm embaralhadas (os mesmos
  títulos populares, em outra ordem): a parte de cima da página muda também.
  Sorteia ao abrir o catálogo (abrir o Cinema de novo = página nova); não troca
  enquanto está aberto (pra nada mudar embaixo do mouse). Quem estava com o
  app aberto antes de uma atualização precisa de Ctrl+R pra pegar o código novo.
  - **Dados:** fileiras em paralelo com prazo de 12 s cada (cache por URL);
    detalhes (`getDetails`) juntam a meta de todos os addons (base Cinemeta,
    sinopse de outro addon se tiver), com cache por título. O Cinemeta só tem
    inglês: nome e sinopse em português vêm do catálogo do FenixFlix (ids `tt`,
    mesma chave) num índice em memória (`localize`); gêneros traduzidos no
    `GENRE_PT`. Com nome em português mostra o texto em vez do logo (logo do
    Cinemeta é em inglês). Sinopse de episódio fica em inglês (só o Cinemeta tem).
    Fundo que falta vem do metahub pelo id do IMDb. Título que não está nas
    fileiras: a tela do título procura pelo nome na busca dos outros addons
    (`findPortuguese`: busca sem artigo, porque o FenixFlix não acha "The
    Matrix" mas acha "matrix"; casa pelo id do IMDb ou, se o addon usa
    `tmdb:...`, pelo mesmo ano + nome parecido) e troca nome/sinopse.
  - **Trailer do destaque:** depois de 3 s, sem som, pelo IFrame API do
    YouTube (`TrailerBg`); só aparece quando o player diz PLAYING, e se der
    erro (bloqueado no país, sem embed) fica o fundo parado. Para ao abrir a
    tela do título. Botão de som. Na tela do título o trailer (com som e
    controles, só ao clicar) também é pelo IFrame API (`TrailerPlayer`). Os dois
    guardam todos os trailers que o Cinemeta conhece (`trailers`) e, se um der
    erro, tentam o próximo (o primeiro costuma estar indisponível); se nenhum
    tocar, a tela do título mostra "Procurar no YouTube". Não usar o embed
    `youtube-nocookie` direto: no teste os trailers davam "Video unavailable".
  - Pôster que não carrega vira o nome do título.
  - Fluidez: imagens `loading="lazy"`, até 30 itens por fileira, um único
    hover por vez, nada disso roda fora do modal (o painel já é code-split).
  - **Fluidez, 2ª rodada (19/12, ele achou "não tão fluido"):** medido no
    navegador da nuvem com um medidor temporário (só na branch): o que pesava
    eram as imagens. O FenixFlix manda pôster do TMDB em `w500` (500x750) pra
    um cartão de 150x225: ~33 M pixels decodificados (~130 MB) pra 5 M na tela.
    Agora `imgSrc()` (`lib/cinemaCatalog.ts`) monta `srcSet` com os tamanhos do
    CDN do TMDB (pôster 185/342/500, fundo 300/780/1280) + `sizes` e o
    navegador escolhe o menor nítido pro zoom/DPI (a 100% pega `w185`):
    12,5 M pixels (~50 MB), -62%. Outros CDNs (metahub) ficam iguais. Também:
    trailer do destaque pausa quando o destaque sai da tela (IntersectionObserver,
    35%) ou a tela do título abre, e continua de onde parou (antes tocava
    escondido o tempo todo); sem `backdrop-blur` (busca e botões sobre o vídeo
    do trailer: blur sobre vídeo redesenha a cada quadro; cor um pouco mais
    opaca no lugar); fileiras com `content-visibility: auto` (fora da tela não
    desenham, 95 imagens carregadas em vez de 136); `Hero`, `TopBar` e
    `PosterCard` com `memo` (hover não re-renderiza o destaque); `transition`
    só de sombra nos cartões. Visual igual. No navegador da nuvem o
    JavaScript já ficava em ~60 fps antes e depois; o ganho é de decodificação,
    memória e placa de vídeo, que a nuvem não mede.
- **Continuar assistindo / voltar à tela (18/12, pedido do dono)** (`lib/cinemaRecent.ts`):
  o `CinemaProvider` grava no localStorage (`macacall-cinema-recent-v1`, até 12)
  cada filme/série que passa no Cinema integrado (não YouTube), com temporada,
  episódio, `episodeId` e onde parou (`roomTime`, grava só quando muda 15 s+).
  Roda pra todo mundo da call (o estado chega pelo LiveKit), então quem
  assistiu junto também tem. `onEnded` marca `ended` (da próxima vez sugere o
  próximo episódio). No painel, com a busca vazia, aparece "Continuar
  assistindo" (X tira da lista); série abre nos episódios com "Continuar T1 E4
  de 38:20" e "Próximo: T1 E5", temporada já certa e "parou aqui" na linha.
  "Trocar stream" (aviso vermelho, erro do próprio player e botão da barra)
  abre o painel com `initial="current"`: direto nos streams do mesmo
  filme/episódio, com "Continuar de X" marcado (`start(init, startAt)`),
  "tocando agora" no link atual e "não tocou" nos que falharam nesta sessão.
  `episodeId` é campo novo e opcional do estado (cliente velho ignora).
  `CinemaPlayerHandle.getTime` devolve `undefined` até o primeiro sync: antes,
  o heartbeat do host mandava 0 enquanto o vídeo carregava e puxava todo mundo
  pro início (trocar stream no meio, "Tentar de novo" do host).
  O YouTube do Cinema faz o mesmo desde 19/12 (antes devolvia 0 até carregar).
- **Filme voltava quando alguém entrava, abria o "geral" ou trocava de call
  (19/12):** o heartbeat do host só atualizava a ref (`stateRef`), não o
  estado do React. Quando o player do host remontava (grade mudou com alguém
  entrando, sair/voltar pro palco), ele sincronizava com o `state` do último
  play/pulo (latência limitada a 3 s), voltava o vídeo pra lá, e o heartbeat
  seguinte mandava esse tempo velho pra todo mundo. Agora o heartbeat do host
  faz `publishState` (estado do host sempre atual; re-render a cada 4 s, como
  já acontecia com quem assiste). Não reintroduzir o "só ref".
- **Dois Cinemas na mesma call (15/12, pedido do dono):** `CINEMA_SLOTS = 2`
  em `useCinemaSync`. O `CinemaProvider` roda um `useCinemaSync(slot)` por
  Cinema, cada um no seu tópico (`mc-cinema` e `mc-cinema-2`, `cinemaTopic`):
  estado, dono, controle, heartbeat, eleição de host e avisos de falha
  separados, então pausar/pular/trocar num não mexe no outro (volume já era
  só de cada player). `useCinema()` lê o Cinema do `CinemaSlotProvider` em
  volta (padrão o 1); `useCinemas()` devolve os dois. No CallStage cada
  Cinema ativo é um quadro (`cinemaKey(i)`, com `cinemaIndex`) e tem seu
  `CinemaLayer` (player, janela de trocar e retry próprios), com key fixa
  pelo índice: acabar o Cinema 1 não remonta o 2. No botão de claquete, o
  menu abre no primeiro Cinema livre e tem abas "Cinema 1 / Cinema 2" pra
  escolher qual começar ou trocar. O fallback "Compartilhar janela do
  Stremio" continua um só (é a tela principal de quem transmite).
- **YouTube no Cinema** (`lib/youtube.ts`, `YouTubeCinemaPlayer.tsx`,
  `YouTubeLink.tsx`): no botão de claquete, colar um link do YouTube começa o
  cinema com `streamUrl = https://www.youtube.com/watch?v=ID` (mesmo
  `useCinemaSync`, sem mudar o protocolo). O CallStage vê que é YouTube e usa
  o player oficial embutido (IFrame API, `controls: 0`) em vez do <video>;
  cada um toca no próprio PC. Sync igual ao do cinema, mas só pula (o YouTube
  não aceita 1,05x). Título vem do oEmbed do YouTube. Autoplay bloqueado:
  botão "Clique pra assistir junto".
  - **Sem legenda**: `cc_load_policy: 0` + `unloadModule("captions"/"cc")`
    no ready e a cada PLAYING (vinha legenda em inglês ligada; 15/12).
  - **Som pra todo mundo** (15/12, "nem todo mundo ouve"): no ready o player
    é desmutado e vai pra 20% (`START_VOLUME`; 100 era alto demais, pedido
    do dono) (o YouTube lembra o mudo/volume antigo de cada
    pessoa no embed). Se o navegador deixar tocar só mudo (autoplay), o
    relógio de 500 ms percebe (`isMuted()` sem a pessoa ter mutado) e
    aparece "O vídeo está sem som aqui. Clique pra ouvir" (clique na página
    libera o som no iframe).
  - **Mouse some** com 2,5 s parado em cima do vídeo tocando (cursor e
    controles, igual player de filme); mexer ou clicar volta. Não some com
    o vídeo pausado nem com os avisos de clique na tela.
  - **Qualidade: não tem.** A API do YouTube não deixa mais escolher
    (`setPlaybackQuality` virou no-op em 2019); o player escolhe sozinho
    pelo tamanho do quadro e pela internet. Tela cheia tende a subir.
- **Painel de transmissão** (`SharePanel.tsx`, no canto inferior esquerdo,
  em volta do "Voz conectada"): telas ao vivo com nome/ícone da janela (o
  desktop manda `share-source-picked` ao escolher no seletor), botões
  Câmera e Transmitir; com transmissão, menu Parar / Alterar (troca a fonte
  na mesma faixa com `replaceTrack`) / Transmitir outra tela / Qualidade
  (aplica ao vivo nas duas; nomes "Screen 1" do Electron viram "Tela 1") / Compartilhar áudio (muta/desmuta; no desktop
  liga mesmo se começou sem).
  O botão de transmissão da barra da call, com transmissão rolando, abre o
  mesmo menu em versão curta (`ShareMenu basic`: parar / alterar / outra
  tela); a engrenagem nele continua abrindo a qualidade.

- **Quem está falando** (`lib/speaking.ts` + `SpeakingTracker.tsx`): dentro da call, mede o áudio de cada um (`useFastSpeaking`) e guarda num store global. A barra lateral (lista do canal de voz), o painel do usuário (`Avatar ring`) e o overlay leem dele. Só dá pra saber de quem está na mesma call que você.

- `CallProvider` (estado da call, `joinCall`/`leaveCall`, mic, ensurdecer,
  dispositivos, qualidade) + `CallLiveKitSession` (a `<LiveKitRoom>` em si,
  carregada sob demanda) + `CallStage.tsx` (palco, tiles, controles, Go Live).
- Clicar num canal de voz já entra (igual ao Discord). Trocar de canal de
  voz desconecta explicitamente antes de conectar no novo
  (`Room.connect()` é no-op se já conectado -- bug antigo, não reintroduzir).
- **Áudio do mic**: filtro de ruído escolhido pela pessoa (DeepFilterNet
  padrão, RNNoise ou nenhum; ver "Supressão de ruído do mic") em cima do
  echoCancellation/noiseSuppression/AGC do navegador, que continuam iguais.
  Preset no desktop "automático" = `musicHighQuality` (64 kbps Opus),
  "alta" = `musicHighQualityStereo`; celular "automático" = `music`.
  RED (redundância contra perda de pacote) e DTX ficam no padrão (ligados)
  pro mic mono.
- **Ensurdecer silencia mic e áudio de tela** dos outros
  (`setVolume(..., Microphone)` + `setVolume(..., ScreenShareAudio)`).
- Qualidade da câmera/áudio aplica ao vivo (`applyVideoQualityLive`), sem
  derrubar a call. **Não mexe em `screenShareEncoding`**:
  `republishAllTracks` mescla opções em toda publicação e sobrescreveria o Go
  Live.
- **Anel verde de quem fala** (`lib/useFastSpeaking.ts`): medido no próprio
  navegador (AnalyserNode no áudio do mic de cada participante, acende na
  hora, apaga após ~300 ms de silêncio) em vez do `ActiveSpeakersChanged` do
  servidor, que chega com atraso. Cai pro aviso do servidor se não der pra
  medir.
- Ping (RTT) aparece na barra "Voz conectada" (`PingIndicator`).

- **Compartilhamento de tela "Go Live"** (`src/lib/screenShare.ts` +
  `src/components/GoLivePanel.tsx`, ligado em `VoiceChannelView.tsx`):
  a tela **não** usa mais o preset de qualidade geral -- antes, no
  "automático", saía 1080p **15 fps** com teto de 2,5 Mbps em VP8, qualquer
  que fosse o conteúdo (jogo travando, vídeo picotado). Agora o botão de
  tela abre um painel onde quem transmite escolhe **resolução** (720p/1080p/
  1440p/Nativa até 4K), **fps** (15/30/60), **perfil** (Texto/Equilibrado/
  Movimento) e **áudio do PC**, salvo em `localStorage`
  (`macacall-share-settings`). Padrão: 1080p30 Equilibrado com áudio (720p30
  no celular). Ideias estudadas no group-sharescreen (Go Live, Nem Tudo --
  licença FARSL, **nenhum código copiado**, só os aprendizados aplicados ao
  LiveKit):
  - **Teto de bitrate com folga** (~2x a média do tier, tabela `MAX_KBPS`):
    teto exatamente na média corta os picos (scroll, troca de cena) e vira
    borrão/congelado. O controle de congestionamento do WebRTC continua
    descendo sozinho; simulcast + `adaptiveStream` atendem quem tem internet
    pior.
  - **Perfil decide contentHint + codec + degradationPreference**: Texto =
    `text` + VP8 + `maintain-resolution`; Equilibrado (padrão) = `detail` +
    **H264** + degradação `balanced` (antes VP8 + `maintain-resolution`, que
    engasgava pra todo mundo ao mesmo tempo quando a CPU/encoder de quem
    transmitia apertava); Movimento = `motion` + **H264** +
    `maintain-framerate` (encoder de hardware na maioria dos PCs, sobra CPU
    pro jogo). **Não usar AV1/VP9 na tela**: o `livekit-client` força
    `contentHint = "motion"` + `L1T3` em codec SVC na tela (workaround de bug
    do Chrome), o que joga fora a vantagem deles em texto.
  - **Áudio da tela em estéreo e sem processamento de voz**
    (`echoCancellation`/`noiseSuppression`/`autoGainControl` = false,
    `channelCount: 2`, preset `musicHighQualityStereo`, `forceStereo`, sem
    DTX/RED) + `restrictOwnAudio: true` (Chrome 140+, ignorado onde não
    existe) pra não recapturar o áudio da própria aba -- senão a voz dos
    outros voltava como eco na transmissão.
  - **Trocar qualidade no meio da transmissão** (engrenagem no botão
    enquanto transmite → `applyScreenShareLive`): reaplica constraints na
    captura atual e republica só a faixa de vídeo da tela (codec/camadas só
    mudam republicando) -- ~1s de transição pra quem assiste, sem abrir o
    seletor de tela de novo. Áudio liga/desliga só na próxima transmissão.
  - `applyVideoQualityLive`/`buildRoomOptions` (`callQuality.ts`) **não
    mexem mais em `screenShareEncoding`**: `republishAllTracks` mescla as
    opções em toda publicação, então mandar encoding de tela ali
    sobrescreveria o que o Go Live escolheu.
  - **Detalhes da transmissão**: botão (ícone de atividade) no tile de tela
    mostra resolução × fps × Mbps × codec ao vivo e, pra quem transmite, se
    está "limitado pela internet/processador" (`qualityLimitationReason`).
  - Tile de tela usa sempre `object-contain` (antes cortava a tela no grid).
  - **Grade da call sempre cabe na tela** (`bestTileSize` + `useElementSize`
    em `CallStage.tsx`): mede a área com ResizeObserver e testa cada número
    de colunas, ficando com o maior tile 16:9 que cabe sem rolar.
  - **"Mostrar apenas telas compartilhadas"** (botão de monitor no topo da
    call e no menu do botão direito de qualquer tile): esconde avatares e
    câmeras; salvo em localStorage (`macacall-screens-only`).
  - **Uma barra só no topo da call**: `CallInterface` não tem mais header
    próprio; `CallHeaderInfo` (AO VIVO + contador) e `ScreensOnlyButton` vão
    na barra do app (`AppShell`) quando você está vendo o canal em que está
    conectado. "Só telas" é um estado compartilhado (`useScreensOnly`).
  - **Esconder participantes** (igual Discord): com uma tela em destaque,
    setinha + ícone de pessoas embaixo dela (sempre visível) esconde/mostra
    a faixa de quadros pequenos; salvo em `macacall-hide-strip`.
  - **Volume por tile**: botão ao lado da tela cheia muta/desmuta; passar o
    mouse abre o slider (0–200%). Mesmo estado do slider do botão direito.
  - **Volumes por pessoa ficam salvos** (`src/lib/volumes.ts`, localStorage
    `macacall-volumes`, voz e tela separados). Bug resolvido: o efeito do
    ensurdecer em `CallLiveKitSession` rodava a cada entrada/saída e fazia
    `setVolume(1)` em todo mundo; agora reaplica o volume salvo.
  - **Volume máximo é 100%**: sem `webAudioMix` o LiveKit põe o volume
    direto em `<audio>.volume`, que lança erro acima de 1. Um volume de
    >100% salvo derrubava o app inteiro (tela "Vish, deu ruim") quando
    alguém entrava/saía. Pra passar de 100% teria que ligar `webAudioMix`.
  - Tela de erro mostra o nome/mensagem do erro e copia a pilha.
  - **Volume até 200%**: a sala usa `webAudioMix: true` (`callQuality.ts`),
    então o volume vira um GainNode; `<StartAudio>` aparece se o navegador
    bloquear o som. `MAX_VOLUME = 2` em `volumes.ts`.
  - **`adaptiveStream: false`** (`buildRoomOptions`): com ele ligado a tela
    1080p vinha em 540p pra quem assistia (camada escolhida pelo tamanho do
    quadro) e o dynacast desligava a camada cheia de quem transmite. Achado
    em 13/12: painel do Macaco mostrava 960×540 sem nenhum limite, upload
    de 348 Mbps.
  - **H264 pela placa de vídeo** (`desktop/main.js`, 16/12): o LiveKit
    negocia H264 constrained baseline (42e01f) e o Chromium no Windows só
    usa o encoder de hardware (Media Foundation) pra esse perfil com a
    feature `PlatformH264CbpEncoding` (desligada por padrão só no Windows).
    Sem ela caía no OpenH264 (processador): 1080p a 14 fps na RX 6600 do
    Macaco. O 1.1.12 tentou `MediaFoundationH264CbpEncoding`, nome antigo
    que o Chromium 150 (Electron 43) ignora -- por isso não mudou nada (a
    queda pra 360p naquele teste não veio da flag, que nem pegou). Camadas
    de simulcast abaixo de 360p seguem no OpenH264 (regra do Chromium) e
    NVIDIA é pulada pelo Chromium nesse perfil (crbug.com/1088650). Se o
    nome da feature mudar de novo numa atualização do Electron, conferir em
    `third_party/blink/renderer/platform/peerconnection/webrtc_util.cc` da
    versão do Chromium. O painel de detalhes da própria tela mostra codec,
    se é placa de vídeo ou processador (`powerEfficientEncoder`) e o
    `encoderImplementation` (esperado: algo com "MediaFoundation" no lugar
    de "OpenH264").
  - **NVIDIA pela placa também (25/12, PC de amigo a 17% de CPU)**
    (`src/lib/gpuCodec.ts`): o Chromium pula o encoder da NVIDIA no H264
    constrained baseline (crbug.com/1088650, `ActivateAsyncEncoder` em
    `media_foundation_video_encode_accelerator_win.cc`), então quem tinha
    NVIDIA transmitia no OpenH264 (processador). Com placa NVIDIA em uso
    (WebGL renderer), antes de cada oferta o app põe o **H264 High** na frente
    dos outros H264 com `setCodecPreferences` (sem mexer no texto do SDP).
    O Chromium só lista High pra enviar quando a placa codifica esse perfil;
    o servidor LiveKit aceita 640032 (High) por padrão e escolhe o primeiro
    H264 da oferta que conhece. Quem assiste não muda nada: o LiveKit nunca
    anuncia High pra quem recebe (de propósito, `createMediaEngine` com
    `IsOfferer` em `pkg/rtc/transport.go`) e repassa o vídeo no 42e01f; o
    decodificador lê o perfil do próprio vídeo. Testado local (LiveKit 1.14.1
    + Electron 43): vídeo High publicado e assistido a 25 fps, decodificando
    normal; reordenação aplicada na oferta e, se o High não puder ser enviado,
    a oferta fica igual à de antes. AMD/Intel ficam como estavam (CBP pela
    placa). `singlePeerConnection` não importa pra isso (o servidor tira o
    High de quem assiste nos dois modos).
  - **Desktop sempre na placa** (`desktop/main.js`): `ignore-gpu-blocklist`
    (driver na lista do Chromium deixava vídeo e desenho da tela no
    processador; se a placa travar de verdade o Chromium volta sozinho) e
    `force_high_performance_gpu` (notebook usa a placa dedicada).
  - **Liga/desliga Placa de vídeo / Processador** (25/12, pedido do dono) no
    rodapé do seletor "Transmitir tela" do desktop (`desktop/picker.html`).
    Padrão placa de vídeo se a pessoa nunca escolheu; a escolha fica salva
    em `encoder-pref.json` (userData) e chega no site pelo evento
    `share-encoder-picked` (`shareSource.onEncoder` no preload). Placa = H264
    (hardware; NVIDIA via High). Processador = **VP8** (libvpx, sempre no
    processador no Windows). O `videoCodec` das opções da tela é um getter
    (`withLiveCodec` em `screenShare.ts`), lido só quando o livekit-client
    espalha as opções no `publishTrack`, ou seja, depois do seletor. No
    navegador não tem seletor próprio: sempre placa. Testado local (cópia do
    desktop apontando pro site local): escolha salva entre aberturas; placa
    publicou H264, processador publicou VP8 (libvpx).
  - **Painel de detalhes pra quem assiste** também mostra se decodifica pela
    placa de vídeo ou processador (`powerEfficientDecoder`) e o
    `decoderImplementation`; codec aparece como "H264 High" quando for.
  - **Buffer na transmissão**: `SmoothScreenShare` põe `jitterBufferTarget`
    = 200 ms nos receivers de tela e áudio da tela (voz fica sem atraso).
  - Tela cheia: cursor, nome e controles somem depois de 2s parado.
  - **Avatares de macaco** (`src/lib/avatar.ts`): SVG próprio gerado no
    navegador a partir do id da pessoa (pelo, cara, olhos, boca, topete,
    acessório e fundo sorteados; mesmo id = mesmo macaco). Sem Dicebear.
  - **Avatar muda a cada abertura do app**: `sessionAvatarSeed` (aleatório
    por carregamento) vai pros outros no atributo `av` da presença do lobby;
    `useLobby().avatarSeeds` mapeia identity → semente pra lista, chat e call.
  - **GPU leve (25/12, ele reclamou de GPU alta ao transmitir/assistir)**:
    nada de `backdrop-blur` por cima de vídeo (o rótulo do nome e o painel de
    detalhes reborravam a cada quadro do vídeo; o modal de Configurações
    também tirou o blur); quadro de tela sem sombra/`transition` e sem anel de
    fala (piscava e repintava o quadro inteiro); a prévia da própria
    transmissão começa escondida (`lib/watching.ts`, "Ver minha transmissão"
    mostra); com o app fora de foco ou minimizado as animações infinitas
    pausam (`lib/idleAnimations.ts` + `html[data-idle]` no CSS). Não mexe em
    encoder, bitrate, resolução nem áudio. **Não usar `backdrop-blur` em nada
    que fique por cima de vídeo.**
  - **Tema de fim de ano (temporário, pedido do dono em 24/12/2026)**
    (`lib/season.ts` + `components/Seasonal.tsx`): liga sozinho de 15/12 a
    06/01 no horário de Brasília e some no dia 07/01. "natal" até 30/12,
    "anonovo" de 31/12 a 06/01. O `<html>` ganha `data-season`, que troca o
    `--primary` (verde no Natal, dourado no Ano Novo) em `globals.css`.
    Macacos (`avatar.ts`) ganham gorro de Papai Noel, chifre de rena com nariz
    vermelho, gorro de duende ou cachecol (Natal) / chapéu de festa, óculos de
    estrela ou tiara com confete (Ano Novo); o macaco em si não muda, só fundo
    e acessório (cache por tema). Logo do gorila (`BrandLogo`) com gorro ou
    chapéu. Pisca-pisca embaixo do cabeçalho da lista de canais (`steps()`,
    sem animar frame a frame), selo "Feliz Natal" / contagem "2027 em Xh" a
    partir das 18h do dia 31 / "Feliz 2027". Neve (ou confete) só nas telas
    de senha e nome. Som de entrar na call vira o "mi mi mi" de Jingle Bells.
    Fogos de 9 s na meia-noite (um `setTimeout`, sem polling; quem abre nos
    primeiros 20 min do ano também vê, uma vez). Desliga em Configurações >
    Fim de ano (aba só aparece na época; `macacall-tema-fim-de-ano` no
    localStorage). "Reduzir movimento" do sistema = sem neve, pisca e fogos.
    Teste: `?tema=natal`, `?tema=anonovo` ou `?tema=virada` (faltam 15 s pra
    meia-noite). Nada disso toca em áudio da call, vídeo ou transmissão; o
    desktop não precisou de versão nova (carrega o site). Pra tirar de vez
    depois: apagar os dois arquivos e as chamadas (`useSeason`, `BrandLogo`,
    `Season*`, `activeSeason` em `avatar.ts`/`sounds.ts`, bloco no CSS).
  - **Configurações (engrenagem)** = `SettingsModal` com abas: "Voz e vídeo"
    (o conteúdo antigo) e "Atalhos" (`ShortcutsTab`).
  - `SettingsModal` vai por `createPortal` pro `<body>`: renderizado dentro
    da barra lateral ele ficava preso nela. Se o mic falhar no teste de nível
    (permissão do Windows, mic ocupado), mostra o motivo e mantém os controles.
  - **Sons** (`src/lib/sounds.ts`, Web Audio sintetizado, sem arquivos):
    entrar/sair (`JoinLeaveSounds` em `CallLiveKitSession`), mutar e
    ensurdecer (`MuteSounds`). Liga/desliga em Voz e vídeo (`macacall-sounds`).
  - **Volume na lista de membros**: botão direito na pessoa (lista da direita
    ou embaixo do canal de voz) → `MemberVolumeMenu`. Mesmo armazenamento do
    tile (`saveVolume(identity, ...)` + `useSavedVolume`), aplica na hora se
    a pessoa estiver na sua call (`setVolumeRoom`).
  - **Recolher a lateral dos canais** (PC, `md` pra cima): botão `PanelLeft`
    no topo esquerdo da barra do canal, par do botão de membros da direita.
    Esconde a coluna de canais (`md:hidden` no wrapper; a gaveta do celular
    segue igual). Salvo por pessoa em `macacall-sidebar-open`
    (`useSidebarOpen` em `MacaCallApp.tsx`). Os controles da call ficam no
    palco, então mic/sair continuam acessíveis com ela recolhida.
  - **Assistir sob demanda** (`src/lib/watching.ts` + `ScreenWatchManager`
    em `CallLiveKitSession`): tela de outra pessoa aparece como prévia com
    "Assistir transmissão"; só então assina vídeo + som da tela. Botão de
    olho cortado no tile pra parar de assistir. Destaque automático só pra
    tela assistida (ou a sua).
    **`useTracks` em `CallStage` precisa de `onlySubscribed: false`**: o
    padrão só devolve faixa assinada, e a tela não assistida sumia de vez
    (sem prévia nem botão) -- bug real em 13/12.
  - **Overlay (desktop)**: `OverlaySync` (dentro da call) manda quem está
    na call + quem fala (useFastSpeaking) via IPC `overlay-update`; main.js
    abre `overlay.html` numa janela transparente, sempre no topo, sem foco e
    sem clique (`setIgnoreMouseEvents`), no canto escolhido do monitor
    principal. Só aparece em call **com jogo em primeiro plano**: o helper
    nativo roda `--foreground` (só em call com overlay ligado) e avisa a
    janela da frente + se cobre o monitor inteiro; navegador, Explorer,
    players e o próprio MacaCall ficam de fora (`NOT_GAMES` em main.js).
    Jogo em janela que não ocupa a tela toda não conta como jogo.
    Não aparece sobre jogo em tela cheia exclusiva (só janela/borderless).
    Liga/desliga e canto na aba "Overlay" das Configurações (`lib/overlay.ts`).
  - **Indicador de conexão de cada um**: `PingPresence` (CallLiveKitSession)
    manda o seu ping no atributo `ping` da presença do lobby (só quando muda
    ±25 ms ou de cor); `SignalBars` (PingIndicator.tsx) mostra as barrinhas
    na lista do canal de voz e no nome dentro da call, com os ms no hover.
  - **Reconexão automática** (`handleDisconnected` em `CallProvider`): se a
    call cai por motivo que não é sair/trocar/duplicado/removido, mantém o
    canal, pega token novo e entra de novo (até 8 tentativas, espera
    crescente até 15s). Mostra "Reconectando...".
  - **Supressão de ruído**: escolha em Voz e vídeo (DeepFilterNet / RNNoise /
    sem filtro). Detalhes na seção própria abaixo.
  - **Atalhos** (`src/lib/shortcuts.ts` + `ShortcutHandler`): mutar mic e
    ensurdecer, **qualquer tecla, sozinha ou com modificador** (ex.: "+"),
    sem padrão. Guardado como modificadores + `KeyboardEvent.code`
    ("Shift+Equal", "NumpadAdd") em `macacall-shortcuts-v2`. Janela em foco:
    keydown na página (tecla sozinha não dispara digitando em input). Desktop
    em segundo plano: `uiohook-napi` no main.js (hook que só observa, a
    tecla continua funcionando nos outros apps; `asarUnpack` no
    package.json); `globalShortcut` só de reserva se o uiohook não carregar
    (esse rouba a tecla). Gravando um atalho novo, os ativos desligam.
  - Câmera desligada fica publicada como "mutada": `CallStage` filtra câmeras
    mutadas pra o tile voltar pro avatar (antes ficava preto).
  - Botões "Link" (topo) e "grade" (call) foram removidos a pedido; clicar
    no tile em destaque volta pra grade.

## Supressão de ruído do mic (DeepFilterNet / RNNoise)

Desde 14/12/2026 (troca pro LiveKit próprio, onde o Krisp não existe).
Decisão do dono: DeepFilterNet padrão; RNNoise como opção leve; se ninguém
usar o RNNoise, ele sai.

- **Escolha** (`src/lib/noiseFilter.ts`): `deepfilternet` | `rnnoise` |
  `off`, salva em `macacall-noise-filter-kind`. Quem tinha desligado o
  Krisp (`macacall-noise-filter` = "0") começa em `off`; o resto em
  DeepFilterNet. Select em Configurações > Voz e vídeo, com o status do que
  está rodando agora (carregando / ativo / sem filtro).
- **Processador** (`src/lib/micNoiseProcessor.ts`, `MicNoiseProcessor`):
  implementa o `TrackProcessor` do livekit-client e vai na faixa do mic com
  `track.setProcessor()`. Grafo: mic cru → AudioContext próprio a 48 kHz
  (`latencyHint: interactive`) → GainNode mono (downmix) → AudioWorklet do
  filtro → MediaStreamDestination mono = faixa publicada. Troca de mic
  (`restart`) só religa a entrada. Se o AudioContext não sair de
  "suspended", o init falha e o mic fica cru (nunca mudo).
- **Componente** `NoiseFilter` (CallLiveKitSession): aplica quando a faixa
  do mic é publicada e quando a escolha muda (fila sequencial + id da
  última escolha pra não embaralhar trocas rápidas). O mic vai cru enquanto
  o filtro carrega: entrar na call nunca espera o download.
- **Religa o som dos outros depois de cada troca** (`kickRemoteAudio`):
  bug relatado em 15/12/2026 -- trocar pro DeepFilterNet no meio da call
  deixava a pessoa sem ouvir ninguém até Ctrl+R. Suspeita (não reproduzido
  fora do PC dele): o DeepFilterNet monta o modelo de uma vez no thread de
  áudio (segundos de CPU) e isso derrubava a saída da call. Depois de cada
  troca (e 2 s depois) chama `room.startAudio()`, o mesmo do botão "ativar o
  som": retoma o AudioContext da call e reconecta cada voz remota nele. Não
  mexe no que é enviado.
- **DeepFilterNet3** (`@workadventure/noise-suppression/deepfilternet`,
  MIT; DeepFilterNet MIT/Apache-2.0): wasm 14,6 MB + modelo 8 MB + worklet.
  O Turbopack acha esses arquivos pelo `new URL(..., import.meta.url)` da
  lib e publica em `/_next/static/media/` com hash (cache eterno). Usa os
  padrões da lib: até 25 dB de corte com voz, 45 dB nas pausas (gate),
  ~71 ms de atraso no total. Mais corte que isso deixa a voz metálica.
  `maxLoad 0.7`: se o filtro usar >70% do tempo real em 2 janelas de 2 s
  seguidas, dispara `onOverload` → o app grava `rnnoise` como escolha e
  mostra um aviso vermelho (com X). Se não carregar, tenta RNNoise nesta
  call; se o RNNoise falhar também, fica sem filtro e avisa.
- **RNNoise** (`@sapphi-red/web-noise-suppressor`, MIT; RNNoise BSD-3,
  wasm da shiguredo Apache-2.0): ~0,4 MB. A lib não tem o truque do
  `import.meta.url`, então `scripts/copy-noise-assets.mjs` copia worklet +
  wasm pra `public/noise/rnnoise/` no `postinstall` e no `prebuild`
  (`public/noise/` fica fora do git).
- **Medido fora do navegador** (worklets reais rodando no Node, voz
  sintética + ruído de ventilador, CPU da nuvem): DeepFilterNet cortou 37 dB
  do ruído nas pausas usando ~15% do tempo real; RNNoise cortou 31 dB
  usando ~2%. Não substitui teste em call real.
- Não mexe em bitrate, codec, RED/DTX, constraints do mic nem na
  transmissão de tela.

## Teste de microfone (Configurações > Voz e vídeo)

Pedido do dono (15/12/2026): ao testar, a call muta e você passa a se ouvir.

- **Componente** `MicTest` (`SettingsModal.tsx`): botão Testar / Parar
  teste + medidor. Parado, o medidor mostra o mic cru (o mesmo de antes);
  testando, mostra o áudio **depois do filtro** (o que vai pros outros).
- **Caminho do áudio** (`src/lib/micTest.ts`, `startMicTest`): captura
  separada do mic escolhido com as constraints padrão do LiveKit
  (noiseSuppression, AGC, voiceIsolation) **menos echoCancellation**: o
  navegador usa o que a página toca como referência de eco, e no teste o
  que toca é a própria voz -- com ele ligado passava só a primeira sílaba
  e o resto sumia (bug relatado em 15/12). Na call fica ligado. → o mesmo
  `MicNoiseProcessor` do filtro escolhido (DeepFilterNet cai pro RNNoise e
  depois pra nenhum, igual à call) → `<audio>` com `setSinkId` na saída
  escolhida. Não publica nada nem mexe na faixa da call. Trocar mic ou
  filtro reinicia o teste; trocar a saída aplica sem reiniciar.
- **Mute da call** (`muteForMicTest` no `CallProvider`): ao começar, guarda
  mic/ensurdecer e liga mudo + ensurdecido (os outros veem, tocam os sons de
  sempre). Ao parar, trocar de aba ou fechar as configurações, volta como
  estava; quem já estava mutado continua. Se a pessoa mexeu no mute durante
  o teste, vale o que ela escolheu. Entrar numa call com o teste ligado
  também muta.
- Com o teste na call ficam dois filtros ligados (o da call, mutada, e o do
  teste): o `onOverload` da call ignora esse período (`isMicTestRunning`)
  pra não trocar a escolha da pessoa pro RNNoise por causa do teste.
- Sem cancelamento de eco, testar com caixa de som pode dar microfonia: o
  texto pede fone.

## Trocar ou ligar o fone no meio da call (sem Ctrl+R)

Bug relatado em 26/12/2026: trocar o headset do dongle pro cabo, ou ligar o
fone já dentro da call, deixava sem som (e o mic no aparelho antigo) até dar
Ctrl+R.

- **Causa**: o áudio da call (AudioContext da sala, `webAudioMix`) e o mic
  abrem no aparelho que era o padrão naquela hora. Quando o Windows troca o
  padrão, o que já está aberto não muda sozinho, e o LiveKit não reabre: pra
  saída ele só troca se o aparelho em uso sumir, e pro mic nunca troca quando
  só o padrão muda. O Windows ainda avisa "aparelho novo" antes de trocar o
  padrão, então nem dá pra decidir na hora do aviso.
- **Correção** (`src/lib/followDevices.ts`, ligado no `CallRoomRef` do
  `CallLiveKitSession`): a cada `devicechange` olha de novo depois de 0,4 s,
  1,5 s e 4 s. Aparelho desejado = o escolhido em Config se existir, senão o
  padrão atual (entrada `default` do Chrome/Electron, achado pelo
  `groupId`). Saída fora dele → `room.switchActiveDevice("audiooutput", id
  real)` (troca o `sinkId` do AudioContext e dos `<audio>`). Mic noutro
  aparelho (compara `groupId`) ou com a faixa encerrada →
  `track.restartTrack()` com as mesmas constraints, só o `deviceId` muda
  (`ideal`, nunca `exact`). Mutado continua mutado; o filtro de ruído só
  religa a entrada. Depois de trocar, `room.startAudio()` agora e 2 s
  depois. Sem opção nova em Config. Firefox/Safari (sem entrada `default`)
  ficam como antes.
- **Mic no teste real (26/12, 03:42)**: tirou do cabo e pôs no dongle, a
  saída trocou e o mic não. Mudanças: (1) o mic reabre pelo id real com
  `exact` (com "default"/"ideal" o Chromium pode reaproveitar a captura que
  ainda está aberta no aparelho antigo); se falhar, cai pro `default`.
  (2) Mic aberto no "default" (como a call entra) reabre no id real na
  primeira mudança de aparelho, sem confiar no `groupId`; dali em diante
  compara o id. (3) O AudioContext do filtro de ruído (`MicNoiseProcessor
  .followOutput`) leva a saída junto com a da call e é retomado: se ficasse
  no aparelho que saiu, o filtro podia parar e o mic novo chegava mudo.
  (4) Checagens até 15 s depois do aviso (fone sem fio liga o mic atrasado),
  até 3 reaberturas por aviso, e "terminou" olha a faixa crua (a pública é a
  do filtro, que nunca termina). (5) Config > Voz e vídeo mostra "Na call
  agora: ..." embaixo de Microfone e Saída, e a lista atualiza quando um
  aparelho entra/sai. O Linux de teste não reproduz a falha do mic (o
  PulseAudio move a captura sozinho), então essas causas são as prováveis,
  não confirmadas.
- A saída escolhida em Config só é aplicada ao entrar se o aparelho existir;
  se aparecer depois, o acompanhamento troca pra ele.
- **"Padrão do sistema" no meio da call matava o mic**: a preferência é `""`
  e o LiveKit pedia `exact: ""` (OverconstrainedError, faixa encerrada).
  `setDevicePreference` agora manda `"default"` pro mic e câmera sem `exact`.
- **Teste** (26/12, local): LiveKit 1.9.11 + 2 Electron 43 + PulseAudio com
  fones simulados, imitando o Windows (aviso antes de trocar o padrão e sem
  mover o que já está aberto). Versão antiga: som e mic presos no dongle.
  Nova: dongle → cabo, fone ligado no meio (caixa → dongle), trocar mutado
  (continua mutado), voz saindo pelo mic novo com DeepFilterNet, aparelho
  escolhido em Config e volta pro padrão. Não testado com fone real no
  Windows.

## Áudio da transmissão no app desktop (só os apps escolhidos)

- Problema: o "loopback" do Electron/Chromium pega o som do PC inteiro,
  inclusive a voz da call, que volta como eco pra quem assiste. Nenhum dos
  dois expõe o "process loopback" do Windows.
- Solução (ideia estudada no Go Live/group-sharescreen, código nosso):
  helper nativo `desktop/native/audiocap.cpp` → `macacall-audiocap.exe`
  (`--list` lista apps com sessão de áudio; `--capture include|exclude
  <pid>` escreve PCM s16le 48 kHz estéreo no stdout, "READY" no stderr, sai
  quando o stdin fecha). Vai no instalador via `extraResources`.
- `main.js`: o seletor de tela mostra "Compartilhar som dos seguintes apps"
  (MacaCall sempre fora; desmarcados lembrados em `audio-prefs.json`). Nada
  desmarcado = 1 captura `exclude <pid do MacaCall>`; algo desmarcado = 1
  captura `include` por processo marcado (a API só aceita 1 processo por
  captura), reescaneando a cada 4s. PCM vai por IPC (`sysaudio-data`).
- Site (`src/lib/desktopAudio.ts`): se `window.macacallDesktop.systemAudio`
  existe, junta os fluxos num AudioWorklet → MediaStreamTrack e publica como
  áudio da tela (`startScreenShare` em `lib/screenShare.ts`). No navegador
  comum segue o `getDisplayMedia` normal.
- **Não testado num Windows de verdade quando foi escrito** (feito num
  container Linux, compilado com mingw). Se der problema, olhar primeiro o
  código de saída do helper (2 = Windows recusou o process loopback).
- Release: workflow `.github/workflows/desktop-release.yml` (Actions → "Desktop
  release" → Run workflow) compila o helper com MSVC, gera o instalador e
  publica o release `desktop-v<versão>` com `latest.yml` -- o auto-update dos
  apps instalados pega sozinho. Lembrar de subir o `version` em
  `desktop/package.json` antes.

## App desktop (Electron, Windows)

- **Abrir com o Windows**: Configurações > Windows (só no desktop) ou menu da
  bandeja. Registra com o argumento `--autostart`; aberto assim, a janela
  nasce escondida na bandeja se "Começar minimizado" (`app-prefs.json`,
  padrão ligado). IPC `autostart-get`/`autostart-set`.
- **Aviso de quem entrou** (`JoinNotifier.tsx` + `join-toast.html`): quando
  alguém que já estava online entra num canal de voz e a janela do MacaCall
  não está em foco, o site manda `join-toast` e o desktop mostra uma
  janelinha própria no canto de baixo à direita (sem foco, por cima do jogo,
  some em 6 s). Botão verde "Entrar na call" entra direto
  (`join-toast-join`); clicar no resto abre o MacaCall. Liga/desliga em
  Configurações > Windows. Não é o toast do Windows porque ele não aceita
  botão naquele lugar.
- **Perfil da transmissão fixo em Movimento** (`FIXED_PROFILE`): a escolha
  Texto/Equilibrado/Movimento saiu da tela a pedido do dono (fluidez).

- **Jogando agora**: o helper `--foreground` agora manda também `title`
  (título da janela) e `desc` (FileDescription do exe). Com o "Jogando agora"
  ligado (Configurações > Jogo e overlay, padrão ligado), o main.js roda o
  vigia sempre; janela em tela cheia/sem borda que não está em `NOT_GAMES`
  vira o jogo atual (nome = título, ou descrição, ou exe) e continua até o
  processo fechar. Também conta em janela: exe de `KNOWN_GAMES` (Roblox,
  Minecraft, CS2...) ou exe dentro de pasta de loja (`GAME_DIRS`: steamapps,
  Epic, Riot, Roblox...; o helper manda `path`), menos launchers.
  Antes só tela cheia contava, e o Roblox (janela) ficava de fora. Segue até o
  processo fechar (checa a cada 5 s). O site recebe por `activity.onGame` e
  publica o atributo `game` no lobby (`ActivitySync`). Aparece na lista de
  membros, no ícone de controle na lista da call e no seu painel.

Pasta `desktop/` — repositório separado em termos de dependências
(`desktop/package.json` próprio, `npm install` ali dentro, não na raiz),
mas versionado no mesmo repo Git. **Não roda o Next.js localmente**: é só
uma janela do Electron apontando pra `https://macacall.vercel.app` (igual
o cliente desktop de verdade do Discord) — então mudar o site (`src/`) não
exige rebuildar o desktop, só muda quando `desktop/` em si muda (janela,
tray, ícone, auto-update). Detalhes completos em `desktop/README.md`
(como rodar local, gerar o instalador, processo de release).

- **Arquivos**: `main.js` (processo principal — janela, tray, single
  instance lock, minimizar-pra-tray), `preload.js` (vazio de propósito —
  o site não precisa de nenhuma API Electron-específica,
  `contextIsolation`/`nodeIntegration` ficam travados), `icon.ico`
  (cópia de `src/app/favicon.ico` — trocar os dois juntos se o ícone
  mudar).
- **Auto-update via GitHub Releases** (`electron-updater`,
  `setupAutoUpdater()` em `main.js`): checa ao abrir, baixa em segundo
  plano, pergunta se quer reiniciar. **Só funciona se toda release tiver
  os dois arquivos** que `npm run dist` gera em `desktop/dist/`: o
  instalador (`MacaCall-Setup-<versão>.exe`) e `latest.yml` (sem esse
  arquivo o `electron-updater` nunca enxerga a release nova).
- **Janela de atualização própria** (`update.html` + `update-preload.js`,
  `setUpdateWindow()` em `main.js`): sem moldura, transparente com cartão
  arredondado, logo do gorila (`logo.png`) e versão atual. Estados:
  procurando → tudo em dia (fecha sozinha em 4s) / baixando (barra de
  progresso via `download-progress`) / pronta ("Reiniciar agora") / erro
  ("Tentar de novo"). Só abre pelo "Verificar atualizações" da bandeja; a
  checagem automática fica quieta e acende o botão "Atualizar agora" na
  barra de título. Nunca usar `dialog.showMessageBox` nativo. E "reiniciar
  agora" não deve reabrir o instalador completo (o assistente do NSIS) —
  só reiniciar direto na versão já baixada.
- **Compartilhar tela precisava de TRÊS ajustes, não dois** — as duas
  primeiras tentativas (ver histórico do arquivo) ainda deixavam "nada
  acontece" ao clicar, porque faltava a terceira causa:
  1. Electron não mostra o seletor de tela/janela sozinho pra
     `getDisplayMedia()` como um Chrome normal mostra — precisa de
     `setDisplayMediaRequestHandler` própria.
  2. `setPermissionRequestHandler` só liberando `"notifications"` e
     `"media"` bloqueia a permissão `"display-capture"`.
  3. **A causa que faltava**: `setPermissionCheckHandler` (o "check"
     síncrono que o Chromium roda ANTES de alguns pedidos de permissão)
     também precisa liberar `"display-capture"` — só arrumar o
     `setPermissionRequestHandler` (item 2) não bastava, porque esse
     check síncrono vetava a chamada silenciosamente antes mesmo do
     request handler ser consultado. Sem erro nenhum visível, exatamente
     como "o botão não faz nada".
  - **Também trocado**: a primeira versão do
    `setDisplayMediaRequestHandler` usava a opção `useSystemPicker: true`
    do Electron, que só funciona (mostra o seletor nativo do SO) em
    Windows 10 build 2004+/Windows 11 e macOS recente — em qualquer outra
    versão, não mostra seletor nenhum, silenciosamente, de novo
    indistinguível de "o botão não faz nada". Trocado por um seletor
    próprio (`desktop/picker.html` + `picker-preload.js`, construído com
    `desktopCapturer.getSources()`) que funciona igual em qualquer
    combinação de SO/versão do Electron suportada, sem depender do
    picker nativo do sistema.
- **Barra de título** (o site não tem uma própria — é um `<header>` de
  página web normal): o Electron injeta `-webkit-app-region: drag` no
  `<header>` de cada tela via `insertCSS` (não mexe no código-fonte do
  site, só em runtime — usuário de navegador normal não é afetado),
  marcando elementos interativos como `no-drag` pra continuarem
  clicáveis. Os botões nativos de minimizar/maximizar/fechar (overlay do
  Windows) ganham uma **faixa reservada de verdade** no topo da janela
  (empurra o app pra baixo por essa altura), em vez de desenhar por cima
  do conteúdo em y=0 — a primeira tentativa deixava os botões nativos
  sobrepostos na lista de membros.

## Janelinha / picture in picture (19/12/2026, pedido do dono)

Botão direito numa tela, câmera ou no Cinema (Stremio integrado ou YouTube)
→ "Abrir em janelinha": o vídeo vai pra uma janelinha por cima de tudo,
inclusive do jogo, que dá pra arrastar e redimensionar.

- **Store** (`src/lib/pip.ts`): alvo (`track` = pessoa + `camera`/`screen`/
  `screen-2`; ou `cinema` + índice) e a janela. `openPip` tem que ser chamado
  no clique (gesto do usuário). Copia o CSS do app (`<link>`/`<style>`) e as
  classes do `<html>`/`<body>` pra janelinha. Recarregar a página fecha.
- **Como a janela nasce**: desktop = `window.open("about:blank",
  "macacall-pip")`; o `main.js` só deixa abrir esse nome e devolve janela sem
  moldura, `alwaysOnTop` nível `screen-saver` (reafirmado a cada 3 s, igual ao
  overlay), `focusable: false` (clicar nela não tira o foco do jogo), 16:9,
  fora da barra de tarefas, sem pai (esconder o app na bandeja não leva ela).
  Tamanho/lugar ficam em `pip-bounds.json` (userData); padrão 480x270 no canto
  de baixo à direita. Navegador = Document Picture-in-Picture (Chrome/Edge);
  sem ele (Firefox/Safari) e no desktop antigo (sem `macacallDesktop.pip`) a
  opção não aparece. **O Document PiP existe no Electron 43 mas nunca abre**
  (testado: a promessa não resolve) -- por isso o desktop usa o window.open.
- **Desenho** (`PipHost.tsx`, montado no `CallLiveKitSession` dentro do
  `CinemaProvider`, fora do palco): `createPortal` na janelinha (mesma origem,
  mesmo processo: React, contexto do LiveKit e eventos funcionam lá). Trocar
  o app pro #geral ou recolher o palco não fecha a janelinha; sair da call,
  a tela parar (3 s de tolerância, republicar dura ~1 s) ou o Cinema acabar
  fecha.
  - Tela/câmera: `VideoTrack` com a **mesma faixa** do LiveKit (nenhum
    download ou decode a mais); o som continua saindo da janela principal e o
    volume da janelinha é o mesmo salvo do quadro (`saveVolume`). Abrir de uma
    tela em prévia já começa a assistir.
  - Cinema: o **próprio player** muda pra janelinha (remonta: alguns segundos
    carregando e sincroniza com a sala; o `getTime` devolve `undefined` até o
    primeiro sync, então não puxa ninguém pro início). Um download, um decode,
    controles iguais. Na grade fica "Passando na janelinha" + "Trazer de
    volta". Trocar stream/link abre na janela principal.
  - YouTube na janelinha: as mensagens do iframe chegam na janelinha, então o
    `pip.ts` repassa as de `www.youtube.com` pra janela principal (onde a
    IFrame API está). **Não testado** (YouTube bloqueado no ambiente de teste).
- **Arrastar/redimensionar no desktop**: janela sem foco não tem barra pra
  arrastar. O site manda `pip-move-start` ("move" ou "resize") depois de 5 px
  de movimento (clique continua clique) e `pip-move-end` ao soltar; o
  `main.js` segue o cursor a cada 8 ms (`screen.getCursorScreenPoint`), limite
  de 60 s se o "soltou" se perder. Redimensionar pelo canto de baixo à direita,
  sempre 16:9, 240 a 1600 px.
- **Tela cheia exclusiva** esconde qualquer janela (overlay também): a
  janelinha aparece por cima de jogo em janela ou sem borda.
- **Testado** (19/12, Linux com Xvfb, LiveKit local, dois Electron, mouse de
  verdade via XTest): câmera, tela e Cinema (MP4 de um addon falso) na
  janelinha tocando; arrastar e redimensionar; X e "Trazer de volta"; mudar
  pro #geral; app escondido na bandeja com a janelinha tocando; desktop sem a
  ponte não mostra a opção. **Não testado**: Windows de verdade (nível do
  topo sobre jogo, foco), YouTube, Document PiP no Chrome.

## Performance da interface (16/12/2026)

Revisão de fluidez sem mexer em áudio, transmissão ou desktop. Regras pra não
desfazer:

- **Lobby em contextos separados** (`LobbyProvider.tsx`): ações (funções
  estáveis + `localIdentity`), pessoas (`members`/`connected`/`error`), chat
  (`messages`/`unread`), canal aberto, sementes de avatar e pings. Antes era um
  contexto só: qualquer mensagem, ping ou mute re-renderizava o app inteiro,
  inclusive a grade da call e as 150 mensagens. Hooks: `useLobbyActions`,
  `useLobbyPeople`, `useActiveChannel`, `useAvatarSeeds`, `usePings`;
  `useLobby()` ainda devolve tudo (e acorda com tudo) -- **em componente que
  re-renderiza muito, use o hook específico**. `members`, `avatarSeeds` e
  `pings` mantêm a mesma referência quando o conteúdo não muda (`useStable`).
- **Grade da call** (`CallInterface`, `memo`): não lê nada do lobby (o
  `VoiceChannelView` só lê os membros quando você não está na call) e o
  `useParticipants` passa `updateOnlyOn` (`lib/participantEvents.ts`) sem
  `ActiveSpeakersChanged`/`ConnectionQualityChanged`, que chegam várias vezes
  por segundo enquanto alguém fala. Mesma coisa no `SpeakingTracker`,
  `OverlaySync`, `CinemaButton` e contador de pessoas. Se a grade passar a
  mostrar algo de outro evento, acrescente o evento na lista.
- **Anel de fala nos quadros** lê o store (`useIsSpeakingId`) do
  `SpeakingTracker`, que mede o áudio de cada pessoa uma vez só. Antes cada
  quadro tinha a própria medição (AnalyserNode + timer de 50 ms): câmera + 2
  telas da mesma pessoa = 4 medições dela.
- **Chat**: a lista é um `MessageList` memoizado com ações estáveis; digitar
  na caixa não re-renderiza mais as mensagens a cada tecla.
- **Code splitting**: Configurações, painel do Cinema, players do Cinema
  (Stremio/YouTube) e o formulário de link do YouTube viram `next/dynamic` e
  só baixam quando abrem. JS do app ao abrir: 928 KB -> 859 KB (255 -> 237 KB
  gzip). O resto é quase todo `livekit-client` (~525 KB), que o lobby precisa
  desde o início. hls.js e os filtros de ruído (WASM 14,6 MB) já eram sob
  demanda.
- **Deixado de fora de propósito**: `adaptiveStream` segue desligado (ver Go
  Live: ligado, a tela vinha em 540p); `backgroundThrottling` da janela
  principal segue o padrão do Electron (desligar faria a janela gastar mais
  CPU minimizada durante o jogo; só vale se o overlay começar a atrasar com o
  MacaCall minimizado).

## Bugs estruturais já resolvidos (não reintroduzir)

- **PeerConnections esgotadas no lobby** (14/12/2026): com a cota do LiveKit
  Cloud estourada, o lobby tentava de novo a cada 5s na mesma Room, com
  `Promise.race` deixando conexões rodando por trás. Depois de horas o Chrome
  recusava criar PeerConnection. Não voltar a reusar a Room nem a retentar sem
  backoff (ver "Como funciona sem banco").

1. **Flexbox `min-height: auto` trap**: qualquer container com `flex-1` que
   também precisa de `overflow-y-auto` no filho **precisa de `min-h-0`**,
   senão ele cresce pro tamanho do conteúdo em vez de encolher pro espaço
   disponível. Afeta toda cadeia de painéis com scroll (chat, lista de
   canais, lista de membros, etc.).
2. **`body` sem altura definida**: `body` só tem `min-h-full` (proposital,
   pras páginas de auth poderem rolar normalmente). Por isso o app shell
   usa `fixed inset-0` em vez de `h-screen flex-1` — com `flex-1`
   dentro de um `body` de altura indefinida, o navegador ignora o
   `height:100vh` e calcula pelo conteúdo, fazendo a página inteira rolar em
   vez do painel certo.

### Cinema: o que se aprendeu testando com addons reais (dez/2026)

- **Poucos links tocam no navegador.** FenixFlix devolve ~16 links HTTP por filme, mas quase todos vêm com
  `notWebReady` (4K/1080p, HEVC/MKV) e vários redirecionam pra páginas mortas (ex.: `od.lk` "conta suspensa"),
  então o `<video>` fica carregando. Só o "HD 720p" (MP4 H.264) costuma tocar -- num MP4 de GB com `moov` no
  fim, que demora pra começar. A UI põe os `notWebReady` atrás de um toggle e o player mostra o código de erro
  do `<video>` (`MediaError`) pra diagnosticar.
- **Torrentio sem Debrid** devolve só `infoHash` (centenas), nada tocável.
- **Teste E2E local** (sem LiveKit Cloud): `livekit-server --dev` (extraído da imagem Docker via API do registry,
  sem daemon), `next start` com `LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey
  LIVEKIT_API_SECRET=secret`, dois contextos Playwright entrando no canal "Call". Sync de play/pause/posição OK.
- **Falha por pessoa**: o mesmo link pode tocar pra um e dar erro pra outro (rede/IP, redirecionamento que
  expira, codec do navegador). Quem falha manda `{t:"err", code, url}` (`-1` = não carregou em 15 s) e, ao
  voltar a tocar, `{t:"ok"}`; `useCinemaSync` guarda em `failures` (zera ao trocar de stream) e quem controla vê
  uma faixa vermelha "Fulano não conseguiu tocar esse link (motivo)" com botão "Trocar stream". Quem falhou vê o
  motivo e "Tentar de novo" (remonta o player via `key`).
