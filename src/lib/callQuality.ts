import {
  AudioPresets,
  Track,
  VideoPresets,
  type LocalParticipant,
  type Room,
  type RoomOptions,
  type TrackPublishOptions,
} from "livekit-client";
import type { DeviceKind, DevicePreferences } from "@/components/CallProvider";
import { installGpuCodecPreference } from "@/lib/gpuCodec";

export type VideoQuality = "data-saver" | "auto" | "high";

export const VIDEO_QUALITY_LABELS: Record<VideoQuality, string> = {
  "data-saver": "Economia de dados",
  auto: "Automática (recomendado)",
  high: "Alta qualidade",
};

export const VIDEO_QUALITY_ORDER: VideoQuality[] = ["data-saver", "auto", "high"];

const VIDEO_QUALITY_KEY = "macacall-video-quality";

export function loadVideoQuality(): VideoQuality {
  if (typeof window === "undefined") return "auto";
  const stored = localStorage.getItem(VIDEO_QUALITY_KEY);
  return stored === "data-saver" || stored === "auto" || stored === "high"
    ? stored
    : "auto";
}

export function saveVideoQuality(quality: VideoQuality) {
  if (typeof window === "undefined") return;
  localStorage.setItem(VIDEO_QUALITY_KEY, quality);
}

export function isMobileDevice() {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

// Camera/audio presets per (device class, quality choice). Kept
// modest even on "high" -- this isn't meant to blow past what a home upload
// speed can sustain, just to stop leaving LiveKit's defaults (which target
// large public rooms, not a handful of friends) on the table. "auto" is the
// recommended default: desktop gets 720p/simulcast, mobile gets a lighter
// 540p to protect battery and mobile data since VP9/AV1 hardware encoding
// isn't available on most phones and software-encoding a full 720p stream
// drains the battery fast.
const PRESETS: Record<"mobile" | "desktop", Record<VideoQuality, {
  camera: typeof VideoPresets.h360;
  audio: typeof AudioPresets.music;
}>> = {
  desktop: {
    "data-saver": {
      camera: VideoPresets.h360,
      audio: AudioPresets.speech,
    },
    auto: {
      camera: VideoPresets.h720,
      // 64 kbps Opus: voz bem mais cheia que os 48 kbps de antes, custo
      // irrelevante numa conexão de PC. Celular segue no "music" (48 kbps).
      audio: AudioPresets.musicHighQuality,
    },
    high: {
      camera: VideoPresets.h1080,
      audio: AudioPresets.musicHighQualityStereo,
    },
  },
  mobile: {
    "data-saver": {
      camera: VideoPresets.h180,
      audio: AudioPresets.speech,
    },
    auto: {
      camera: VideoPresets.h540,
      audio: AudioPresets.music,
    },
    high: {
      camera: VideoPresets.h720,
      audio: AudioPresets.musicHighQuality,
    },
  },
};

function getQualityPreset(quality: VideoQuality) {
  return PRESETS[isMobileDevice() ? "mobile" : "desktop"][quality];
}

/**
 * Builds the LiveKit `RoomOptions` for a chosen quality level.
 *
 * Deliberately leaves `videoCodec` unset (SDK default is VP8) instead of
 * forcing VP9/AV1: those compress better but have no hardware encoder on
 * iOS/most Android devices, so forcing them would mean software-encoding
 * video on phones -- worse battery life and dropped frames on exactly the
 * devices that can least afford it. VP8 has broad hardware encode support
 * and LiveKit still negotiates simulcast fine with it.
 */
// Screen share is NOT here: it has its own "Go Live" settings, chosen by
// whoever is sharing (src/lib/screenShare.ts). It also stays out of
// applyVideoQualityLive's publish options below, so changing the camera
// quality mid-call doesn't overwrite the share's own encoding when
// republishAllTracks merges options into every publication.
export function buildRoomOptions(quality: VideoQuality): RoomOptions {
  const preset = getQualityPreset(quality);
  // NVIDIA: transmissão em H264 High pra usar a placa (lib/gpuCodec.ts).
  installGpuCodecPreference();
  return {
    // adaptiveStream desligado: ele escolhe a camada do vídeo pelo tamanho
    // do quadro na tela de quem assiste, então uma tela 1080p num quadro de
    // ~1000px vinha na camada de 540p (borrada) -- e o dynacast ainda
    // desligava a camada 1080p de quem transmite porque ninguém pedia.
    // Sem ele, quem assiste pede a melhor camada e o servidor só desce se a
    // internet de quem assiste não aguentar. Tela não assistida nem é
    // assinada (lib/watching.ts), então não gasta à toa.
    adaptiveStream: false,
    dynacast: true,
    // Áudio de quem fala/transmite passa por um GainNode (Web Audio) em vez
    // do <audio>.volume, que trava em 100%: é o que deixa subir até 200%.
    webAudioMix: true,
    videoCaptureDefaults: {
      resolution: preset.camera.resolution,
    },
    publishDefaults: {
      simulcast: true,
      videoEncoding: preset.camera.encoding,
      audioPreset: preset.audio,
    },
  };
}

/**
 * Applies a quality change to an already-connected room, without leaving and
 * rejoining the call (which would drop audio + video for everyone for a few
 * seconds -- see the "sumiço ao mover de canal" bug in doc.md, same root
 * cause: tearing down and rebuilding the whole peer connection).
 *
 * Two separate mechanisms, both much lighter than a reconnect:
 *  1. `localParticipant.republishAllTracks(..., false)` renegotiates the
 *     bitrate/audio-preset of whatever's already publishing *without*
 *     stopping capture -- no visible glitch, mic/camera keep running.
 *  2. The camera's actual capture *resolution* can only change by
 *     restarting that one MediaStreamTrack (new getUserMedia constraints).
 *     That's a real interruption, but scoped to the camera track alone --
 *     the room connection, mic and screen share are untouched, and it only
 *     runs when a camera track is actually live (off/muted camera is
 *     left alone so this never turns it back on for the user).
 *
 * Also updates `room.options` in place so any track published *after* this
 * call (e.g. starting screen share for the first time, or an automatic
 * reconnect) picks up the new preset too, instead of the one captured at
 * join time.
 */
export async function applyVideoQualityLive(
  room: Room,
  quality: VideoQuality,
  devicePreferences: DevicePreferences,
) {
  const preset = getQualityPreset(quality);
  const publishOptions: TrackPublishOptions = {
    simulcast: true,
    videoEncoding: preset.camera.encoding,
    audioPreset: preset.audio,
  };

  room.options.videoCaptureDefaults = {
    ...room.options.videoCaptureDefaults,
    resolution: preset.camera.resolution,
  };
  room.options.publishDefaults = {
    ...room.options.publishDefaults,
    ...publishOptions,
  };

  const lp: LocalParticipant = room.localParticipant;

  await lp.republishAllTracks(publishOptions, false).catch(() => {});

  const cameraPub = lp.getTrackPublication(Track.Source.Camera);
  if (cameraPub && !cameraPub.isMuted) {
    const videoInputId = devicePreferences["videoinput" satisfies DeviceKind];
    await lp.setCameraEnabled(false);
    await lp.setCameraEnabled(
      true,
      { deviceId: videoInputId, resolution: preset.camera.resolution },
      { simulcast: true, videoEncoding: preset.camera.encoding },
    );
  }
}
