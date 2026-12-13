"use client";

/**
 * Áudio da transmissão vindo do app desktop (Windows): só os apps marcados no
 * seletor de tela, e nunca o próprio MacaCall -- então a voz da call não volta
 * pra quem assiste. Quem captura é o helper nativo do desktop
 * (desktop/native/audiocap.cpp, "process loopback" do Windows); ele manda PCM
 * (s16le, 48 kHz, estéreo) por IPC, um fluxo por app. Aqui cada fluxo vira um
 * AudioWorklet e todos são somados num MediaStreamDestination: o resultado é
 * um MediaStreamTrack normal, publicado como áudio da tela.
 *
 * No navegador comum `window.macacallDesktop` não existe e nada disso roda.
 */

type DesktopSystemAudio = {
  available: boolean;
  start: () => Promise<boolean>;
  stop: () => void;
  onData: (cb: (id: string, chunk: Uint8Array) => void) => () => void;
  onStreamEnded: (cb: (id: string) => void) => () => void;
};

declare global {
  interface Window {
    macacallDesktop?: { systemAudio?: DesktopSystemAudio };
  }
}

const RATE = 48000;

// Ring buffer por fluxo: segura no máximo ~250 ms; se encher (aba em
// segundo plano, engasgo), descarta o mais velho pra latência não crescer.
const WORKLET = `
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = ${RATE} * 2 / 4; // 250 ms estéreo intercalado
    this.buf = new Float32Array(this.size);
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.started = false;
    this.port.onmessage = (e) => {
      const data = e.data;
      for (let i = 0; i < data.length; i++) {
        if (this.count === this.size) {
          this.read = (this.read + 1) % this.size;
          this.count--;
        }
        this.buf[this.write] = data[i];
        this.write = (this.write + 1) % this.size;
        this.count++;
      }
    };
  }
  process(_inputs, outputs) {
    const left = outputs[0][0];
    const right = outputs[0][1] || outputs[0][0];
    // Espera juntar ~40 ms antes de tocar, pra não picotar no começo.
    if (!this.started && this.count < ${RATE} * 2 * 0.04) return true;
    this.started = true;
    for (let i = 0; i < left.length; i++) {
      if (this.count >= 2) {
        left[i] = this.buf[this.read];
        right[i] = this.buf[(this.read + 1) % this.size];
        this.read = (this.read + 2) % this.size;
        this.count -= 2;
      } else {
        left[i] = 0;
        right[i] = 0;
        this.started = false;
      }
    }
    return true;
  }
}
registerProcessor("macacall-pcm-player", PcmPlayer);
`;

export function hasDesktopAudio(): boolean {
  return typeof window !== "undefined" && Boolean(window.macacallDesktop?.systemAudio?.available);
}

export type DesktopAudioCapture = { track: MediaStreamTrack; stop: () => void };

/** Começa a captura no desktop e devolve a faixa de áudio pronta pra publicar. */
export async function startDesktopAudio(): Promise<DesktopAudioCapture | null> {
  const api = window.macacallDesktop?.systemAudio;
  if (!api?.available) return null;

  const ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const dest = ctx.createMediaStreamDestination();
  dest.channelCount = 2;
  const nodes = new Map<string, AudioWorkletNode>();
  // Sobra de byte ímpar entre pedaços do pipe (amostra de 16 bits cortada).
  const leftovers = new Map<string, Uint8Array>();

  function nodeFor(id: string) {
    let node = nodes.get(id);
    if (!node) {
      node = new AudioWorkletNode(ctx, "macacall-pcm-player", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(dest);
      nodes.set(id, node);
    }
    return node;
  }

  const offData = api.onData((id, raw) => {
    let bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike);
    const prev = leftovers.get(id);
    if (prev) {
      const merged = new Uint8Array(prev.length + bytes.length);
      merged.set(prev);
      merged.set(bytes, prev.length);
      bytes = merged;
      leftovers.delete(id);
    }
    const usable = bytes.length - (bytes.length % 4); // frame estéreo = 4 bytes
    if (usable < bytes.length) leftovers.set(id, bytes.slice(usable));
    if (usable === 0) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, usable);
    const samples = new Float32Array(usable / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    nodeFor(id).port.postMessage(samples, [samples.buffer]);
  });

  const offEnded = api.onStreamEnded((id) => {
    nodes.get(id)?.disconnect();
    nodes.delete(id);
    leftovers.delete(id);
  });

  const ok = await api.start().catch(() => false);
  if (!ok) {
    offData();
    offEnded();
    api.stop();
    void ctx.close();
    return null;
  }
  void ctx.resume();

  const track = dest.stream.getAudioTracks()[0];
  let stopped = false;
  return {
    track,
    stop() {
      if (stopped) return;
      stopped = true;
      offData();
      offEnded();
      api.stop();
      track.stop();
      nodes.forEach((n) => n.disconnect());
      void ctx.close();
    },
  };
}
