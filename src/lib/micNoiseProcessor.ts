/**
 * Processador da faixa do mic no LiveKit (`LocalAudioTrack.setProcessor`):
 * mic cru → AudioContext 48 kHz → filtro (AudioWorklet + wasm) → faixa nova
 * que é a que vai pra call. Tudo no PC de quem fala; o servidor só repassa.
 *
 * Os arquivos são servidos pelo próprio site, nada de CDN de terceiro:
 * DeepFilterNet (worklet + wasm 14,6 MB + modelo 8 MB) sai do bundle do Next
 * em /_next/static/media/ com nome com hash (cache eterno no navegador);
 * RNNoise em /noise/rnnoise/ (copiado por scripts/copy-noise-assets.mjs).
 * As bibliotecas só são baixadas quando alguém entra numa call com filtro.
 *
 * Não mexe em bitrate, codec, RED/DTX nem nas constraints do mic
 * (echoCancellation/AGC do navegador continuam como estavam).
 */
import type { Track, TrackProcessor, ProcessorOptions } from "livekit-client";

export type NoiseEngine = "deepfilternet" | "rnnoise";

const RNN = {
  moduleUrl: "/noise/rnnoise/worklet.js",
  url: "/noise/rnnoise/rnnoise.wasm",
  simdUrl: "/noise/rnnoise/rnnoise_simd.wasm",
};

export const processorName = (engine: NoiseEngine) => `macacall-${engine}`;

export function noiseFilterSupported() {
  return (
    typeof window !== "undefined" &&
    typeof AudioContext !== "undefined" &&
    typeof AudioWorkletNode !== "undefined" &&
    typeof WebAssembly !== "undefined"
  );
}

export class MicNoiseProcessor implements TrackProcessor<Track.Kind.Audio> {
  name: string;
  processedTrack?: MediaStreamTrack;

  private ctx?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private mono?: GainNode;
  private node?: AudioWorkletNode;
  private dest?: MediaStreamAudioDestinationNode;
  private disposeNode?: () => void;
  private destroyed = false;

  constructor(
    private engine: NoiseEngine,
    private onOverload?: (load: number) => void,
  ) {
    this.name = processorName(engine);
  }

  init = async (opts: ProcessorOptions<Track.Kind.Audio>) => {
    try {
      await this.build(opts.track);
    } catch (err) {
      await this.destroy();
      throw err;
    }
  };

  restart = async (opts: ProcessorOptions<Track.Kind.Audio>) => {
    // Troca de microfone: só religa a entrada, a faixa processada continua
    // a mesma.
    if (!this.ctx || !this.mono || !opts.track) return;
    this.source?.disconnect();
    this.source = this.ctx.createMediaStreamSource(new MediaStream([opts.track]));
    this.source.connect(this.mono);
  };

  /**
   * Troca de fone no meio da call (lib/followDevices.ts): o AudioContext do
   * filtro também tem uma saída (não toca nada, mas é o relógio dele). Se ela
   * ficar no aparelho que sumiu ou deixou de ser o padrão, o filtro pode
   * parar e o mic novo chega mudo pros outros. Leva a saída dele junto com a
   * da call e garante que está rodando.
   */
  followOutput = async (sinkId: string) => {
    const ctx = this.ctx as (AudioContext & { sinkId?: unknown; setSinkId?: (id: string) => Promise<void> }) | undefined;
    if (!ctx || this.destroyed || ctx.state === "closed") return;
    if (typeof ctx.setSinkId === "function" && ctx.sinkId !== sinkId) {
      await ctx.setSinkId(sinkId).catch(() => {});
    }
    if (ctx.state !== "running") await ctx.resume().catch(() => {});
  };

  destroy = async () => {
    this.destroyed = true;
    try {
      this.source?.disconnect();
      this.disposeNode?.();
      this.node?.disconnect();
      this.mono?.disconnect();
    } catch {}
    this.processedTrack?.stop();
    const ctx = this.ctx;
    this.ctx = undefined;
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => {});
  };

  private async build(track: MediaStreamTrack) {
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    this.ctx = ctx;
    if (ctx.state !== "running") await ctx.resume().catch(() => {});
    // Contexto parado = faixa muda. Melhor falhar e deixar o mic cru.
    if (ctx.state !== "running") throw new Error("AudioContext não iniciou");
    ctx.addEventListener("statechange", () => {
      if (!this.destroyed && ctx.state === "suspended") ctx.resume().catch(() => {});
    });

    // Os filtros trabalham em mono (igual ao mic). Força o downmix antes.
    this.mono = new GainNode(ctx, { channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });

    if (this.engine === "deepfilternet") {
      const { createDeepFilterNetAudioWorklet } = await import("@workadventure/noise-suppression/deepfilternet");
      // O download (só na 1ª vez) acontece aqui dentro, com o LiveKit
      // segurando a trava da faixa: nesse meio tempo o mic segue cru na
      // call e só a troca de microfone espera.
      const handle = await createDeepFilterNetAudioWorklet(ctx, {
        // Padrões da biblioteca (testados por eles): até 25 dB de corte com
        // alguém falando, 45 dB nas pausas. Mais que isso deixa a voz
        // "metálica" e o fundo picotando.
        maxLoad: 0.7,
        onOverload: (load) => {
          if (!this.destroyed) this.onOverload?.(load);
        },
      });
      this.node = handle.node;
      this.disposeNode = handle.dispose;
      this.mono.connect(handle.node);
      await handle.ready;
    } else {
      const { loadRnnoise, RnnoiseWorkletNode } = await import("@sapphi-red/web-noise-suppressor");
      const wasmBinary = await loadRnnoise({ url: RNN.url, simdUrl: RNN.simdUrl });
      await ctx.audioWorklet.addModule(RNN.moduleUrl);
      const node = new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
      this.node = node;
      this.disposeNode = () => node.destroy();
      this.mono.connect(node);
    }
    if (this.destroyed) throw new Error("cancelado");

    this.dest = ctx.createMediaStreamDestination();
    this.dest.channelCount = 1;
    this.node.connect(this.dest);
    this.source = ctx.createMediaStreamSource(new MediaStream([track]));
    this.source.connect(this.mono);
    this.processedTrack = this.dest.stream.getAudioTracks()[0];
  }
}
