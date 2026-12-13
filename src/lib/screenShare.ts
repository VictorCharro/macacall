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

export function defaultShareSettings(): ShareSettings {
  return isMobile()
    ? { resolution: "720p", fps: 30, profile: "balanced", audio: true }
    : { resolution: "1080p", fps: 30, profile: "balanced", audio: true };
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
      profile: SHARE_PROFILES.includes(raw.profile as ShareProfile)
        ? (raw.profile as ShareProfile)
        : fallback.profile,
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

export function buildScreenShareOptions(settings: ShareSettings): {
  capture: ScreenShareCaptureOptions;
  publish: TrackPublishOptions;
} {
  const dims = DIMENSIONS[settings.resolution];
  const profile = PROFILE_ENCODING[settings.profile];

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
    publish: {
      videoCodec: profile.codec,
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
    },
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

export async function startScreenShare(lp: LocalParticipant, settings: ShareSettings) {
  const { capture, publish } = buildScreenShareOptions(settings);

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

    // Parou a tela (botão, "parar de compartilhar" do Windows, saiu da
    // call): para a captura de áudio junto.
    const onUnpublished = (pub: LocalTrackPublication) => {
      if (pub.source !== Track.Source.ScreenShare || republishing) return;
      lp.off(ParticipantEvent.LocalTrackUnpublished, onUnpublished);
      stopDesktopAudio(lp);
    };
    lp.on(ParticipantEvent.LocalTrackUnpublished, onUnpublished);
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
  const pub = lp.getTrackPublication(Track.Source.ScreenShare);
  const track = pub?.videoTrack as LocalVideoTrack | undefined;
  if (!track) return;

  const { capture, publish } = buildScreenShareOptions(settings);
  const dims = DIMENSIONS[settings.resolution];

  await track.mediaStreamTrack
    .applyConstraints({
      width: { ideal: dims.width },
      height: { ideal: dims.height },
      frameRate: settings.fps,
    })
    .catch(() => {});
  if (capture.contentHint) track.mediaStreamTrack.contentHint = capture.contentHint;

  republishing = true;
  try {
    await lp.unpublishTrack(track, false);
    await lp.publishTrack(track, { ...publish, source: Track.Source.ScreenShare });
  } finally {
    republishing = false;
  }
}
