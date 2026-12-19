# MacaCall

Um "Discord 2" pra galera: um servidor só, com canais de voz e texto fixos,
compartilhamento de tela em alta qualidade e app pra Windows. Sem conta e
sem banco de dados: abre, digita a senha do servidor (uma vez por aparelho)
e o nome, e entra.

- **Site:** https://macacall.vercel.app
- **App pra Windows:** instalador na última release em
  [Releases](https://github.com/VictorCharro/macacall/releases) (arquivo
  `MacaCall-Setup-<versão>.exe`). Depois de instalado, ele se atualiza sozinho.

## O que tem

**Voz e tela**
- Canais de voz fixos: Call, Partido PB e Castigo do Pedrão.
- Transmissão de tela até 4K/60 fps, sempre no perfil Movimento (fluidez
  primeiro). Qualidade muda ao vivo (resolução e fps).
- Duas telas ao mesmo tempo por pessoa, cada uma no seu quadro.
- Assistir sob demanda: a tela dos outros só baixa quando você clica em Assistir.
- Cinema: botão de claquete na call pra passar um filme (janela do Stremio)
  pra todo mundo, em 1080p com o som do filme.
- Dois Cinemas ao mesmo tempo na mesma call (Cinema 1 e Cinema 2), cada um
  na sua tela e totalmente independente: pausar, pular, trocar o vídeo ou
  mexer no volume de um não muda o outro.
- Volume por pessoa até 200% (botão direito), salvo por pessoa.
- Supressão de ruído no mic à escolha em Configurações > Voz e vídeo:
  DeepFilterNet (padrão, melhor qualidade), RNNoise (leve) ou sem filtro.
  Troca na hora, no meio da call, e fica salvo por pessoa.
- Indicador de ping, anel verde de quem está falando, reconexão automática,
  sons de entrar/sair/mutar.

**Chat (#geral)**
- Mensagens, respostas, editar e apagar (3 pontinhos ou botão direito).
- Arquivos e prints até 10 MB (clipe, arrastar ou Ctrl+V), com prévia antes
  de enviar. Imagem tem Copiar/Salvar no botão direito.
- Menção com @ (e @todos), com destaque, som e notificação.
- Só quem está online recebe: não tem servidor guardando mensagem nem arquivo.

**Só no app desktop (Windows)**
- Áudio da transmissão só dos apps escolhidos (a call nunca vaza pra
  transmissão).
- Atalhos globais de mutar/ensurdecer com qualquer tecla, funcionando em jogo.
- Overlay no canto da tela durante jogo em tela cheia, com quem está falando.
- "Jogando agora" embaixo do seu nome.
- Aviso no canto da tela quando alguém entra numa call, com botão "Entrar na call".
- Abrir junto com o Windows (minimizado na bandeja).
- Atualização automática.

## Como funciona

- **Next.js 16 + LiveKit (servidor próprio).** Voz, vídeo e tela vão por um
  LiveKit nosso, numa VM da Oracle (`server/livekit/`). Saiu do LiveKit Cloud
  em dez/2026 porque a cota grátis acabava.
- **Sem banco:** todo mundo com o app aberto fica numa sala invisível do
  LiveKit (o "lobby"). Dela vêm a lista de quem está online, quem está em qual
  call, o chat (text streams) e os arquivos (byte streams). O histórico do chat
  fica no navegador de cada um e é repassado pra quem chega.
- **Supressão de ruído:** roda no PC de quem fala, como processador da faixa
  do mic no LiveKit (`src/lib/micNoiseProcessor.ts`), então funciona com o
  servidor próprio (o Krisp que tinha antes só existia no LiveKit Cloud).
  DeepFilterNet3 via `@workadventure/noise-suppression` (MIT; o modelo
  DeepFilterNet é MIT/Apache-2.0), RNNoise via
  `@sapphi-red/web-noise-suppressor` (MIT; RNNoise é BSD-3). Os arquivos são
  servidos pelo próprio site, sem CDN de fora. Se o PC não der conta do
  DeepFilterNet (o áudio picotaria), o app troca sozinho pro RNNoise e avisa.
- **App desktop:** Electron que abre o site da Vercel (pasta `desktop/`),
  mais um helper nativo em C++ (`desktop/native/audiocap.cpp`) pra capturar
  o som por app e detectar o jogo em primeiro plano.

## Servidor de voz (LiveKit próprio)

Fica em `server/livekit/`: `docker-compose.yml` (LiveKit + Caddy pro HTTPS)
e `install.sh`, que gera a config e a chave, libera o firewall da VM e sobe
tudo. Na VM:

```bash
git clone https://github.com/VictorCharro/macacall.git
cd macacall/server/livekit
./install.sh                         # sem domínio: usa <ip>.sslip.io
# ou: DOMAIN=voz.meudominio.com ./install.sh
```

Na Oracle Cloud, a Security List da VCN precisa liberar (Ingress, origem
`0.0.0.0/0`): TCP 80, 443, 7881 e UDP 7882, 3478. O script mostra no fim os
valores de `LIVEKIT_URL`, `LIVEKIT_API_KEY` e `LIVEKIT_API_SECRET` pra pôr
na Vercel, junto com `SERVER_PASSWORD` (a senha do servidor; sem ela ninguém
entra). Atualizar o servidor: `docker compose pull && docker compose up -d`.

Detalhes de arquitetura, decisões e bugs já resolvidos estão em
[`doc.md`](doc.md).

## Rodar em dev

Precisa de Node 20+ e de um projeto no LiveKit (Cloud ou servidor próprio).

```bash
npm install
# .env.local
LIVEKIT_URL=wss://<seu-projeto>.livekit.cloud
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
SERVER_PASSWORD=...   # senha que a tela de entrada pede

npm run dev        # http://localhost:3000
# (o npm install já copia o RNNoise pra public/noise/; o DeepFilterNet vem
#  do bundle do Next)
npm run lint
npm run build
```

App desktop (aponta pro site publicado):

```bash
cd desktop
npm install
npm start
```

## Publicar

- **Site:** todo push na `master` vira deploy na Vercel.
- **App desktop:** todo push na `master` que mexe em `desktop/` roda o
  workflow "Desktop release" (`.github/workflows/desktop-release.yml`), que
  compila o helper nativo, gera o instalador, sobe a versão e publica no
  GitHub Releases. Os apps instalados baixam sozinhos. Mudança só no site
  não precisa de release: o app carrega o site.
