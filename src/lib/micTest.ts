/**
 * Teste de microfone (Configurações > Voz e vídeo): você se escuta do jeito
 * que os outros te ouvem. Mesmo caminho da call -- mic escolhido, mesmas
 * constraints que o LiveKit usa por padrão (supressão básica e AGC do
 * navegador; o cancelamento de eco fica desligado, ver openMic) e o mesmo
 * filtro de ruído (MicNoiseProcessor) --,
 * tocando na saída de áudio escolhida.
 *
 * É uma captura separada, só local: não publica nada nem mexe na faixa da
 * call. Quem muta a call durante o teste é o CallProvider (muteForMicTest).
 */
import { Track, type ProcessorOptions } from "livekit-client";
import { MicNoiseProcessor, noiseFilterSupported, type NoiseEngine } from "@/lib/micNoiseProcessor";
import type { NoiseFilterKind } from "@/lib/noiseFilter";

export type MicTestFilter = NoiseEngine | "off";

// Com o teste rodando na call, ficam dois filtros ligados (o da call, mutada,
// e o do teste). O aviso de "PC não dá conta" da call ignora esse período pra
// não trocar a escolha da pessoa por causa do teste.
let running = 0;
export const isMicTestRunning = () => running > 0;

export type MicTestHandle = {
  /** Filtro que ficou de fato (pode cair pro RNNoise ou pra nenhum). */
  filter: MicTestFilter;
  setSinkId: (sinkId: string) => void;
  stop: () => void;
};

async function openMic(deviceId?: string): Promise<MediaStream> {
  const base = {
    // Iguais aos padrões de captura do livekit-client (audioDefaults), menos
    // o cancelamento de eco: o navegador usa o que a página toca como
    // referência de "eco", e aqui o que toca é a sua própria voz -- ele
    // deixava passar a primeira sílaba e cortava o resto. Na call isso não
    // acontece (o que toca é a voz dos outros), e de fone não há eco.
    autoGainControl: true,
    echoCancellation: false,
    noiseSuppression: true,
    voiceIsolation: true,
  } as MediaTrackConstraints;
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { ...base, deviceId: { exact: deviceId } } : base,
      video: false,
    });
  } catch (e) {
    // Mic salvo pode ter sumido (fone desplugado): tenta o padrão.
    if (!deviceId) throw e;
    return navigator.mediaDevices.getUserMedia({ audio: base, video: false });
  }
}

async function withFilter(
  track: MediaStreamTrack,
  wanted: NoiseFilterKind,
  onOverload: () => void,
): Promise<{ out: MediaStreamTrack; filter: MicTestFilter; proc?: MicNoiseProcessor }> {
  if (wanted === "off" || !noiseFilterSupported()) return { out: track, filter: "off" };
  const engines: NoiseEngine[] = wanted === "deepfilternet" ? ["deepfilternet", "rnnoise"] : ["rnnoise"];
  for (const engine of engines) {
    const proc = new MicNoiseProcessor(engine, onOverload);
    try {
      await proc.init({ kind: Track.Kind.Audio, track } as ProcessorOptions<Track.Kind.Audio>);
      if (proc.processedTrack) return { out: proc.processedTrack, filter: engine, proc };
      await proc.destroy();
    } catch (err) {
      console.warn("[mic-test]", engine, err);
    }
  }
  return { out: track, filter: "off" };
}

export async function startMicTest(opts: {
  deviceId?: string;
  sinkId?: string;
  filter: NoiseFilterKind;
  onLevel: (level: number) => void;
  onOverload: () => void;
}): Promise<MicTestHandle> {
  const stream = await openMic(opts.deviceId);
  const raw = stream.getAudioTracks()[0];
  running++;
  let stopped = false;
  let proc: MicNoiseProcessor | undefined;
  let ctx: AudioContext | undefined;
  let audio: HTMLAudioElement | undefined;
  let raf = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    running--;
    cancelAnimationFrame(raf);
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
    ctx?.close().catch(() => {});
    proc?.destroy().catch(() => {});
    raw.stop();
    opts.onLevel(0);
  };

  try {
    const filtered = await withFilter(raw, opts.filter, opts.onOverload);
    proc = filtered.proc;
    const out = new MediaStream([filtered.out]);

    // Medidor depois do filtro: mostra o que vai pros outros.
    ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(out).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += (v - 128) * (v - 128);
      opts.onLevel(Math.min(1, (Math.sqrt(sum / data.length) / 128) * 4));
      raf = requestAnimationFrame(tick);
    };
    tick();

    audio = new Audio();
    audio.srcObject = out;
    const setSinkId = (sinkId: string) => {
      const el = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      el.setSinkId?.(sinkId).catch(() => {});
    };
    if (opts.sinkId) setSinkId(opts.sinkId);
    await audio.play();
    if (stopped) throw new Error("cancelado");

    return { filter: filtered.filter, setSinkId, stop };
  } catch (err) {
    stop();
    throw err;
  }
}
