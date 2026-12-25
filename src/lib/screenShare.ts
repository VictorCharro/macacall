import {
  AudioPresets,
  LocalAudioTrack,
  ParticipantEvent,
  Track,
  type AudioCaptureOptions,
  type LocalParticipant,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type ScreenShareCaptureOptions,
  type TrackPublishOptions,
  type VideoCodec,
} from "livekit-client";
import { hasDesktopAudio, startDesktopAudio, type DesktopAudioCapture } from "@/lib/desktopAudio";

/**
 * "Go Live": configuração do compartilhamento de tela, escolhida por quem
 * transmite (resolução, fps, pra que tipo de conteúdo otimizar, áudio do PC).
 *
 * Antes a tela saía no preset genérico de qualidade (callQuality.ts): no
 * "automático" isso era 1080p a 15 fps com teto de 2,5 Mbps e VP8, qualquer
 * que fosse o conteúdo -- jogo travando, vídeo picotado. As ideias aqui vêm
 * de estudar como o group-sharescreen (Go Live, do Nem Tudo) trata o mesmo
 * problema num mesh P2P; o código é nosso, adaptado ao LiveKit (SFU, um
 * encode só por quem transmite):
 *
 *  - Teto de bitrate com folga (~2x a média do tier): o teto exatamente na
 *    média corta justo os momentos de muito movimento (scroll, troca de
 *    cena) e é isso que vira borrão/congelado. O controle de congestionamento
 *    do WebRTC continua descendo sozinho quando a rede não aguenta.
 *  - Perfil de conteúdo decide contentHint + codec + degradationPreference:
 *    texto/código mantém resolução (prefere perder frame a borrar letra),
 *    jogo/vídeo mantém fps em H264 (encoder de hardware na maioria dos PCs,
 *    sobra CPU pro jogo).
 *  - Áudio do PC em estéreo, sem o processamento de voz (cancelamento de eco,
 *    supressão de ruído e ganho automático estragam música/jogo), e pedindo
 *    pro navegador não capturar o áudio da própria aba (onde suportado), pra
 *    a voz dos outros não voltar como eco na transmissão.
 *
 * Por que não AV1/VP9 pra tela: o livekit-client força contentHint "motion" e
 * L1T3 em qualquer codec SVC na tela (bug do Chrome com modo de tela + SVC),
 * o que joga fora justamente a vantagem deles em texto. VP8 em modo de tela
 * (contentHint text/detail) segura texto melhor nesse cenário.
 */

export type ShareResolution = "720p" | "1080p" | "1440p" | "native";
export type ShareFps = 15 | 30 | 60;
export type ShareProfile = "text" | "balanced" | "motion";

export type ShareSettings = {
  resolution: ShareResolution;
  fps: ShareFps;
  profile: ShareProfile;
  audio: boolean;
};

export const SHARE_RESOLUTIONS: ShareResolution[] = ["720p", "1080p", "1440p", "native"];
export const SHARE_FPS: ShareFps[] = [15, 30, 60];
export const SHARE_PROFILES: ShareProfile[] = ["text", "balanced", "motion"];

export const SHARE_RESOLUTION_LABELS: Record<ShareResolution, string> = {
  "720p": "720p",
  "1080p": "1080p",
  "1440p": "1440p",
  native: "Nativa",
};

export const SHARE_PROFILE_LABELS: Record<ShareProfile, { title: string; hint: string }> = {
  text: { title: "Texto", hint: "Código, slides, docs: letra sempre nítida" },
  balanced: { title: "Equilibrado", hint: "Navegador, apps, um pouco de tudo" },
  motion: { title: "Movimento", hint: "Jogos e vídeos: fps lisinho" },
};

const DIMENSIONS: Record<ShareResolution, { width: number; height: number }> = {
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  "1440p": { width: 2560, height: 1440 },
  // "Nativa" = a resolução da tela, até 4K (ideal, sem upscale de tela menor).
  native: { width: 3840, height: 2160 },
};

// Teto do encoder em kbps, já com folga pros picos. Não é o que sai o tempo
// todo: tela parada gasta bem menos, e a rede de quem assiste é atendida
// pelas camadas de simulcast + adaptiveStream do LiveKit.
const MAX_KBPS: Record<ShareResolution, Record<ShareFps, number>> = {
  "720p": { 15: 1500, 30: 2500, 60: 4000 },
  "1080p": { 15: 3000, 30: 5000, 60: 8000 },
  "1440p": { 15: 5000, 30: 8000, 60: 12000 },
  native: { 15: 7000, 30: 12000, 60: 18000 },
};

const PROFILE_ENCODING: Record<
  ShareProfile,
  {
    contentHint: "text" | "detail" | "motion";
    codec: VideoCodec;
    degradation: RTCDegradationPreference;
  }
> = {
  text: { contentHint: "text", codec: "vp8", degradation: "maintain-resolution" },
  // Equilibrado (o padrão) é o que o Discord faz: H264 (encoder de hardware
  // na maioria dos PCs, sobra CPU) e degradação "balanced" -- quando a rede
  // ou a CPU apertam, desce um pouco a resolução E o fps em vez de congelar
  // a imagem esperando o quadro nítido (era a causa das engasgadas).
  balanced: { contentHint: "detail", codec: "h264", degradation: "balanced" },
  motion: { contentHint: "motion", codec: "h264", degradation: "maintain-framerate" },
};

const STORAGE_KEY = "macacall-share-settings";

function isMobile() {
  return typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

// Perfil fixo em "Movimento" (pedido do dono: priorizar fluidez). A escolha
// de perfil saiu da tela; o tipo continua pra não mexer no resto.
export const FIXED_PROFILE: ShareProfile = "motion";

export function defaultShareSettings(): ShareSettings {
  return isMobile()
    ? { resolution: "720p", fps: 30, profile: FIXED_PROFILE, audio: true }
    : { resolution: "1080p", fps: 30, profile: FIXED_PROFILE, audio: true };
}

export function loadShareSettings(): ShareSettings {
  const fallback = defaultShareSettings();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<ShareSettings> | null;
    if (!raw) return fallback;
    return {
      resolution: SHARE_RESOLUTIONS.includes(raw.resolution as ShareResolution)
        ? (raw.resolution as ShareResolution)
        : fallback.resolution,
      fps: SHARE_FPS.includes(raw.fps as ShareFps) ? (raw.fps as ShareFps) : fallback.fps,
      profile: FIXED_PROFILE,
      audio: typeof raw.audio === "boolean" ? raw.audio : fallback.audio,
    };
  } catch {
    return fallback;
  }
}

export function saveShareSettings(settings: ShareSettings) {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

/** Upload máximo que a transmissão pode usar, pra mostrar na UI. */
export function shareMaxMbps(settings: ShareSettings) {
  return MAX_KBPS[settings.resolution][settings.fps] / 1000;
}

// ---------------------------------------------------------------------------
// Placa de vídeo x processador (liga/desliga no seletor de tela do desktop;
// padrão placa de vídeo, fica salvo no desktop). Placa = H264 (encoder de
// hardware; NVIDIA via H264 High, lib/gpuCodec.ts). Processador = VP8, que
// no Windows sempre roda no processador (libvpx) -- pra quando a placa dá
// problema (tela preta, travando). No navegador não tem seletor: placa.
// ---------------------------------------------------------------------------
export type ShareEncoder = "gpu" | "cpu";
let shareEncoder: ShareEncoder = "gpu";

if (typeof window !== "undefined") {
  (
    window as unknown as {
      macacallDesktop?: { shareSource?: { onEncoder?: (cb: (e: ShareEncoder) => void) => void } };
    }
  ).macacallDesktop?.shareSource?.onEncoder?.((encoder) => {
    shareEncoder = encoder === "cpu" ? "cpu" : "gpu";
  });
}

export function currentShareEncoder(): ShareEncoder {
  return shareEncoder;
}

/**
 * O codec é lido só na hora de publicar (o livekit-client espalha as opções
 * depois do getDisplayMedia, ou seja, depois do seletor), então o
 * liga/desliga escolhido no seletor já vale pra essa transmissão.
 */
function withLiveCodec(publish: TrackPublishOptions, gpuCodec: VideoCodec): TrackPublishOptions {
  Object.defineProperty(publish, "videoCodec", {
    enumerable: true,
    configurable: true,
    get: () => (shareEncoder === "cpu" ? "vp8" : gpuCodec),
  });
  return publish;
}

export function buildScreenShareOptions(settings: ShareSettings): {
  capture: ScreenShareCaptureOptions;
  publish: TrackPublishOptions;
} {
  const dims = DIMENSIONS[settings.resolution];
  const profile = PROFILE_ENCODING[FIXED_PROFILE];

  // Constraints extras (restrictOwnAudio, Chrome 140+) passam direto pro
  // getDisplayMedia -- o livekit-client repassa o objeto de áudio como está.
  // Navegador que não conhece a chave simplesmente ignora.
  const audio = settings.audio
    ? ({
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        restrictOwnAudio: true,
      } as AudioCaptureOptions)
    : false;

  return {
    capture: {
      audio,
      resolution: { width: dims.width, height: dims.height, frameRate: settings.fps },
      contentHint: profile.contentHint,
      systemAudio: "include",
      surfaceSwitching: "include",
      selfBrowserSurface: "exclude",
    },
    publish: withLiveCodec({
      degradationPreference: profile.degradation,
      simulcast: true,
      screenShareEncoding: {
        maxBitrate: MAX_KBPS[settings.resolution][settings.fps] * 1000,
        maxFramerate: settings.fps,
        priority: "high",
      },
      // Só afetam a faixa de áudio da tela (o mic tem a publicação própria).
      audioPreset: AudioPresets.musicHighQualityStereo,
      forceStereo: settings.audio,
      dtx: false,
      red: false,
    }, profile.codec),
  };
}

// ---------------------------------------------------------------------------
// Duas telas ao mesmo tempo: a "principal" (nome qualquer, vem do
// setScreenShareEnabled, leva o áudio da transmissão) e a segunda, publicada
// à mão com o nome SECOND_SCREEN_NAME, só vídeo. Cada uma é uma faixa
// separada (quadro e botão de assistir próprios). Como o LiveKit acha "a"
// tela por getTrackPublication(ScreenShare) -- que devolve só a primeira --,
// aqui tudo procura pelo nome.
// ---------------------------------------------------------------------------
export const SECOND_SCREEN_NAME = "screen-2";

export function isSecondScreenName(name: string | undefined) {
  return name === SECOND_SCREEN_NAME;
}

export function primaryScreenPub(lp: LocalParticipant): LocalTrackPublication | undefined {
  for (const pub of lp.trackPublications.values()) {
    if (pub.source === Track.Source.ScreenShare && !isSecondScreenName(pub.trackName)) return pub;
  }
  return undefined;
}

export function secondScreenPub(lp: LocalParticipant): LocalTrackPublication | undefined {
  for (const pub of lp.trackPublications.values()) {
    if (pub.source === Track.Source.ScreenShare && isSecondScreenName(pub.trackName)) return pub;
  }
  return undefined;
}

// Nome do que está sendo transmitido (janela/tela escolhida no seletor do
// desktop). No navegador não tem como saber: fica "Tela 1"/"Tela 2".
type ScreenLabel = { name: string; icon: string | null };
const labels = new Map<1 | 2, ScreenLabel>();
const labelListeners = new Set<() => void>();
let lastPicked: ScreenLabel | null = null;

if (typeof window !== "undefined") {
  const api = (
    window as unknown as {
      macacallDesktop?: { shareSource?: { onPicked: (cb: (s: ScreenLabel) => void) => void } };
    }
  ).macacallDesktop?.shareSource;
  api?.onPicked((src) => {
    lastPicked = {
      name: ptName(String(src?.name ?? "")).slice(0, 80),
      icon: typeof src?.icon === "string" && src.icon.startsWith("data:image/") ? src.icon : null,
    };
  });
}

// Nome em inglês que vem do Windows/Electron ("Screen 1") vira português.
function ptName(name: string) {
  const t = name.trim();
  const m = /^Screen\s*(\d+)$/i.exec(t);
  if (m) return `Tela ${m[1]}`;
  if (/^entire screen$/i.test(t)) return "Tela inteira";
  return t;
}

function setLabel(slot: 1 | 2, label: ScreenLabel | null) {
  if (label) labels.set(slot, label);
  else labels.delete(slot);
  labelListeners.forEach((l) => l());
}

function takePicked(): ScreenLabel | null {
  const p = lastPicked;
  lastPicked = null;
  return p && p.name ? p : null;
}

export function screenLabel(slot: 1 | 2): ScreenLabel {
  return labels.get(slot) ?? { name: slot === 1 ? "Tela 1" : "Tela 2", icon: null };
}

export function onScreenLabelsChange(cb: () => void) {
  labelListeners.add(cb);
  return () => {
    labelListeners.delete(cb);
  };
}

let desktopAudio: DesktopAudioCapture | null = null;
let republishing = false;

function stopDesktopAudio(lp: LocalParticipant) {
  const capture = desktopAudio;
  desktopAudio = null;
  if (!capture) return;
  capture.stop();
  const pub = lp.getTrackPublication(Track.Source.ScreenShareAudio);
  if (pub?.track) lp.unpublishTrack(pub.track).catch(() => {});
}

// Parou a tela principal (botão, "parar de compartilhar" do Windows, saiu da
// call): para a segunda e o áudio junto.
function watchPrimaryEnd(lp: LocalParticipant) {
  const onUnpublished = (pub: LocalTrackPublication) => {
    if (pub.source !== Track.Source.ScreenShare || isSecondScreenName(pub.trackName) || republishing) return;
    lp.off(ParticipantEvent.LocalTrackUnpublished, onUnpublished);
    stopDesktopAudio(lp);
    const second = secondScreenPub(lp);
    if (second?.track) lp.unpublishTrack(second.track).catch(() => {});
    setLabel(1, null);
    setLabel(2, null);
  };
  lp.on(ParticipantEvent.LocalTrackUnpublished, onUnpublished);
}

export async function startScreenShare(lp: LocalParticipant, settings: ShareSettings) {
  lastPicked = null;
  await startPrimary(lp, settings);
  if (primaryScreenPub(lp)) {
    setLabel(1, takePicked());
    watchPrimaryEnd(lp);
  }
}

async function startPrimary(
  lp: LocalParticipant,
  settings: ShareSettings,
  override?: (publish: TrackPublishOptions) => TrackPublishOptions,
) {
  const built = buildScreenShareOptions(settings);
  const capture = built.capture;
  const publish = override ? override(built.publish) : built.publish;

  // App desktop no Windows: o áudio vem do helper nativo (só os apps marcados
  // no seletor, nunca o MacaCall), não do getDisplayMedia -- que pegaria o PC
  // inteiro, inclusive a voz da call.
  if (settings.audio && hasDesktopAudio()) {
    // Continua pedindo áudio no getDisplayMedia: é isso que faz o seletor do
    // desktop mostrar a lista de apps. O desktop não devolve áudio nenhum
    // por ali (só o vídeo) quando o helper existe.
    await lp.setScreenShareEnabled(true, capture, publish);
    if (lp.getTrackPublication(Track.Source.ScreenShareAudio)) return; // desktop sem o helper
    stopDesktopAudio(lp);
    const audio = await startDesktopAudio().catch(() => null);
    if (!audio) return;
    if (!lp.isScreenShareEnabled) {
      audio.stop();
      return;
    }
    desktopAudio = audio;
    const track = new LocalAudioTrack(audio.track, undefined, false);
    await lp.publishTrack(track, { ...publish, source: Track.Source.ScreenShareAudio });
    return;
  }

  await lp.setScreenShareEnabled(true, capture, publish);
}

/**
 * Troca resolução/fps/perfil com a transmissão rolando, sem abrir o seletor
 * de tela de novo: reaplica as constraints na captura que já existe e
 * republica só a faixa de vídeo da tela com os parâmetros novos (codec e
 * camadas de simulcast só mudam republicando). Quem assiste vê ~1s de
 * transição; mic, câmera e áudio da tela não são tocados. Ligar/desligar o
 * áudio do PC só vale pra próxima transmissão (precisa de captura nova).
 */
export async function applyScreenShareLive(lp: LocalParticipant, settings: ShareSettings) {
  const pubs = [primaryScreenPub(lp), secondScreenPub(lp)].filter(Boolean) as LocalTrackPublication[];
  if (pubs.length === 0) return;
  const { capture, publish } = buildScreenShareOptions(settings);
  const dims = DIMENSIONS[settings.resolution];

  republishing = true;
  try {
    for (const pub of pubs) {
      const track = pub.videoTrack as LocalVideoTrack | undefined;
      if (!track) continue;
      const name = pub.trackName;
      await track.mediaStreamTrack
        .applyConstraints({
          width: { ideal: dims.width },
          height: { ideal: dims.height },
          frameRate: settings.fps,
        })
        .catch(() => {});
      if (capture.contentHint) track.mediaStreamTrack.contentHint = capture.contentHint;
      await lp.unpublishTrack(track, false);
      const opts = isCinemaName(name) ? cinemaPublish(publish) : publish;
      await lp.publishTrack(track, { ...opts, name, source: Track.Source.ScreenShare });
    }
  } finally {
    republishing = false;
  }
}

// ---------------------------------------------------------------------------
// Cinema: transmissão de filme (janela do Stremio) pra call inteira. É a tela
// principal com nome CINEMA_NAME, sempre 1080p 30 fps em Movimento, som do
// filme ligado e teto de bitrate maior que o de tela comum (filme tem
// movimento o tempo todo). Quem está na call assiste na hora (sem clicar em
// Assistir). Só quem criou controla o filme, no Stremio dele.
// ---------------------------------------------------------------------------
export const CINEMA_NAME = "cinema";
const CINEMA_MAX_KBPS = 8000;

export function isCinemaName(name: string | undefined) {
  return name === CINEMA_NAME;
}

export const CINEMA_SETTINGS: ShareSettings = {
  resolution: "1080p",
  fps: 30,
  profile: FIXED_PROFILE,
  audio: true,
};

function cinemaPublish(publish: TrackPublishOptions): TrackPublishOptions {
  const { videoCodec: _codec, ...rest } = publish;
  void _codec;
  return withLiveCodec({
    ...rest,
    name: CINEMA_NAME,
    screenShareEncoding: {
      ...publish.screenShareEncoding,
      maxBitrate: CINEMA_MAX_KBPS * 1000,
      maxFramerate: 30,
      priority: "high",
    },
  }, PROFILE_ENCODING[FIXED_PROFILE].codec);
}

export async function startCinema(lp: LocalParticipant) {
  // Já transmitindo: troca pela sessão de cinema.
  if (primaryScreenPub(lp)) await stopAllScreens(lp);
  lastPicked = null;
  await startPrimary(lp, CINEMA_SETTINGS, cinemaPublish);
  if (primaryScreenPub(lp)) {
    setLabel(1, takePicked());
    watchPrimaryEnd(lp);
  }
}

/** Segunda tela (só vídeo), com as mesmas configurações da primeira. */
export async function startSecondScreen(lp: LocalParticipant, settings: ShareSettings) {
  if (!primaryScreenPub(lp) || secondScreenPub(lp)) return;
  const { capture, publish } = buildScreenShareOptions(settings);
  lastPicked = null;
  const tracks = await lp.createScreenTracks({ ...capture, audio: false });
  const video = tracks.find((t) => t.kind === Track.Kind.Video) as LocalVideoTrack | undefined;
  tracks.filter((t) => t !== video).forEach((t) => t.stop());
  if (!video) return;
  // A principal pode ter parado enquanto o seletor estava aberto.
  if (!primaryScreenPub(lp)) {
    video.stop();
    return;
  }
  await lp.publishTrack(video, { ...publish, name: SECOND_SCREEN_NAME, source: Track.Source.ScreenShare });
  setLabel(2, takePicked());
  video.mediaStreamTrack.addEventListener("ended", () => setLabel(2, null));
}

export async function stopSecondScreen(lp: LocalParticipant) {
  const pub = secondScreenPub(lp);
  if (pub?.track) await lp.unpublishTrack(pub.track).catch(() => {});
  setLabel(2, null);
}

/** Para tudo: as duas telas e o áudio da transmissão. */
export async function stopAllScreens(lp: LocalParticipant) {
  await stopSecondScreen(lp);
  const pub = primaryScreenPub(lp);
  if (pub?.track) await lp.unpublishTrack(pub.track).catch(() => {});
  stopDesktopAudio(lp);
  const audioPub = lp.getTrackPublication(Track.Source.ScreenShareAudio);
  if (audioPub?.track) await lp.unpublishTrack(audioPub.track).catch(() => {});
  setLabel(1, null);
  setLabel(2, null);
}

/**
 * Para uma tela só. Parar a principal com a segunda rolando: a segunda vira
 * a principal (republica com outro nome, ~1s de transição pra quem vê) e o
 * áudio continua.
 */
export async function stopScreen(lp: LocalParticipant, slot: 1 | 2, settings: ShareSettings) {
  if (slot === 2) return stopSecondScreen(lp);
  const second = secondScreenPub(lp);
  if (!second?.track) return stopAllScreens(lp);
  const primary = primaryScreenPub(lp);
  const { publish } = buildScreenShareOptions(settings);
  const secondTrack = second.track as LocalVideoTrack;
  republishing = true;
  try {
    if (primary?.track) await lp.unpublishTrack(primary.track).catch(() => {});
    await lp.unpublishTrack(secondTrack, false);
    await lp.publishTrack(secondTrack, { ...publish, name: "screen", source: Track.Source.ScreenShare });
  } finally {
    republishing = false;
  }
  setLabel(1, labels.get(2) ?? null);
  setLabel(2, null);
}

/**
 * Troca o que está sendo transmitido sem parar: abre o seletor de novo e
 * troca a imagem na mesma faixa (quem assiste continua assistindo). Na
 * principal, o áudio recomeça com os apps escolhidos de novo.
 */
export async function changeScreenSource(lp: LocalParticipant, slot: 1 | 2, settings: ShareSettings) {
  const pub = slot === 1 ? primaryScreenPub(lp) : secondScreenPub(lp);
  const track = pub?.videoTrack as LocalVideoTrack | undefined;
  if (!track) return;
  const { capture, publish } = buildScreenShareOptions(settings);
  const withAudio = slot === 1 && settings.audio;
  lastPicked = null;
  const tracks = await lp.createScreenTracks({ ...capture, audio: withAudio ? capture.audio : false });
  const video = tracks.find((t) => t.kind === Track.Kind.Video) as LocalVideoTrack | undefined;
  const browserAudio = tracks.find((t) => t.kind === Track.Kind.Audio);
  if (!video) {
    tracks.forEach((t) => t.stop());
    return;
  }
  const newMst = video.mediaStreamTrack;
  if (capture.contentHint) newMst.contentHint = capture.contentHint;
  const old = track.mediaStreamTrack;
  await track.replaceTrack(newMst);
  old.stop();
  setLabel(slot, takePicked());

  if (slot !== 1) return;
  if (withAudio && hasDesktopAudio()) {
    // Apps marcados no seletor podem ter mudado: recomeça a captura.
    stopDesktopAudio(lp);
    const audio = await startDesktopAudio().catch(() => null);
    if (!audio) return;
    if (!primaryScreenPub(lp)) {
      audio.stop();
      return;
    }
    desktopAudio = audio;
    await lp.publishTrack(new LocalAudioTrack(audio.track, undefined, false), {
      ...publish,
      source: Track.Source.ScreenShareAudio,
    });
  } else if (browserAudio) {
    const oldAudio = lp.getTrackPublication(Track.Source.ScreenShareAudio);
    if (oldAudio?.track) await lp.unpublishTrack(oldAudio.track).catch(() => {});
    await lp.publishTrack(browserAudio, { ...publish, source: Track.Source.ScreenShareAudio });
  }
}

/** Áudio da transmissão: "on", "off" (mutado) ou "none" (não tem). */
export function screenAudioState(lp: LocalParticipant): "on" | "off" | "none" {
  const pub = lp.getTrackPublication(Track.Source.ScreenShareAudio);
  if (!pub?.track) return "none";
  return pub.isMuted ? "off" : "on";
}

/** Liga/desliga o som da transmissão sem parar a tela. No desktop dá pra
 *  ligar mesmo se começou sem; no navegador só muta/desmuta. */
export async function setScreenAudio(lp: LocalParticipant, on: boolean, settings: ShareSettings) {
  const pub = lp.getTrackPublication(Track.Source.ScreenShareAudio);
  if (pub?.track) {
    if (on) await pub.unmute();
    else await pub.mute();
    return;
  }
  if (!on || !hasDesktopAudio() || !primaryScreenPub(lp)) return;
  const { publish } = buildScreenShareOptions(settings);
  const audio = await startDesktopAudio().catch(() => null);
  if (!audio) return;
  if (!primaryScreenPub(lp)) {
    audio.stop();
    return;
  }
  stopDesktopAudio(lp);
  desktopAudio = audio;
  await lp.publishTrack(new LocalAudioTrack(audio.track, undefined, false), {
    ...publish,
    source: Track.Source.ScreenShareAudio,
  });
}
