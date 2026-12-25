/**
 * Transmissão de tela pela placa de vídeo também em PC com placa NVIDIA.
 *
 * O LiveKit negocia H264 "constrained baseline" (42e01f) e o Chromium, no
 * Windows, se recusa a usar o encoder da NVIDIA nesse perfil
 * (crbug.com/1088650, em media_foundation_video_encode_accelerator_win.cc):
 * pula a placa e cai no OpenH264, que roda no processador. AMD e Intel não
 * têm esse bloqueio (por isso a RX 6600 do dono já usava a placa).
 *
 * A saída é pedir H264 High (64xxxx), que o Chromium só oferece pra enviar
 * quando a placa codifica esse perfil -- e aí não pula a NVIDIA. O servidor
 * LiveKit aceita High (640032) por padrão e escolhe o primeiro H264 da
 * oferta que ele conhece, então basta colocar o High na frente dos outros
 * H264 com setCodecPreferences (API padrão, sem mexer no texto do SDP).
 * O resto da lista fica igual, então se o High falhar o WebRTC ainda tem o
 * H264 comum como plano B.
 *
 * Só liga com NVIDIA na placa em uso: em AMD/Intel o H264 comum já vai pela
 * placa e está bom, não mexemos. Quem assiste não precisa de nada: o servidor
 * LiveKit nunca anuncia High pra quem recebe e repassa o vídeo High no tipo
 * H264 comum (de propósito, em pkg/rtc/transport.go); o decodificador lê o
 * perfil do próprio vídeo e decodifica normal.
 */

let installed = false;
let nvidiaCache: boolean | null = null;

function rendererName(): string {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return typeof name === "string" ? name : "";
  } catch {
    return "";
  }
}

/** A placa que o app está usando agora é NVIDIA? */
export function usesNvidiaGpu(): boolean {
  if (nvidiaCache !== null) return nvidiaCache;
  nvidiaCache = /nvidia|geforce|quadro|rtx\b/i.test(rendererName());
  return nvidiaCache;
}

type Codec = RTCRtpCodec & { sdpFmtpLine?: string };

function isH264(c: Codec) {
  return c.mimeType.toLowerCase() === "video/h264";
}

/** profile_idc 0x64 = High (RFC 6184). */
export function isH264High(c: Codec) {
  if (!isH264(c)) return false;
  const m = /profile-level-id=([0-9a-f]{6})/i.exec(c.sdpFmtpLine ?? "");
  return !!m && m[1].toLowerCase().startsWith("64");
}

/**
 * Mesma lista, com os H264 High movidos pra posição do primeiro H264.
 * Devolve null se não tem High (placa não codifica) ou se já está na frente.
 */
export function preferH264High<T extends Codec>(codecs: T[]): T[] | null {
  const firstH264 = codecs.findIndex(isH264);
  if (firstH264 < 0) return null;
  const high = codecs.filter(isH264High);
  if (high.length === 0 || isH264High(codecs[firstH264])) return null;
  const rest = codecs.filter((c) => !isH264High(c));
  const at = rest.findIndex(isH264);
  return [...rest.slice(0, at), ...high, ...rest.slice(at)];
}

function sameCodec(a: Codec, b: Codec) {
  return (
    a.mimeType.toLowerCase() === b.mimeType.toLowerCase() &&
    a.clockRate === b.clockRate &&
    (a.channels ?? 0) === (b.channels ?? 0) &&
    (a.sdpFmtpLine ?? "") === (b.sdpFmtpLine ?? "")
  );
}

function applyPreferences(pc: RTCPeerConnection) {
  if (typeof RTCRtpSender === "undefined" || !RTCRtpSender.getCapabilities) return;
  if (typeof RTCRtpTransceiver === "undefined" || !("setCodecPreferences" in RTCRtpTransceiver.prototype)) return;
  const sendCaps = RTCRtpSender.getCapabilities("video")?.codecs as Codec[] | undefined;
  if (!sendCaps) return;
  const ordered = preferH264High(sendCaps);
  if (!ordered) return;
  const recvCaps = (RTCRtpReceiver.getCapabilities?.("video")?.codecs ?? []) as Codec[];

  for (const t of pc.getTransceivers()) {
    if (t.currentDirection === "stopped" || t.sender.track?.kind !== "video") continue;
    if (t.direction !== "sendonly" && t.direction !== "sendrecv") continue;
    try {
      t.setCodecPreferences(ordered);
    } catch {
      // Navegador que só aceita codecs que ele também decodifica: tenta com
      // os que estão nas duas listas (o High está, todo Chrome decodifica).
      try {
        t.setCodecPreferences(ordered.filter((c) => recvCaps.some((r) => sameCodec(r, c))));
      } catch {
        // deixa como o navegador quiser (H264 comum, como antes)
      }
    }
  }
}

/**
 * Instala uma vez: antes de cada oferta do WebRTC, põe o H264 High na frente
 * nos transceivers de vídeo que enviam. Não faz nada fora de NVIDIA.
 */
export function installGpuCodecPreference() {
  if (installed || typeof window === "undefined" || typeof RTCPeerConnection === "undefined") return;
  installed = true;
  if (!usesNvidiaGpu()) return;
  const original = RTCPeerConnection.prototype.createOffer;
  RTCPeerConnection.prototype.createOffer = function createOffer(this: RTCPeerConnection, ...args: unknown[]) {
    try {
      applyPreferences(this);
    } catch {
      // nunca atrapalha a call
    }
    return (original as (...a: unknown[]) => Promise<RTCSessionDescriptionInit>).apply(this, args);
  } as typeof RTCPeerConnection.prototype.createOffer;
}
