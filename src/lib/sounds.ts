/**
 * Sons curtos da call (entrar/sair, mutar, ensurdecer), sintetizados aqui
 * mesmo com Web Audio -- sem arquivo de áudio. Ajudam a saber, no meio do
 * jogo, se o atalho funcionou. Liga/desliga em Configurações > Voz e vídeo.
 */
export type SoundKind = "join" | "leave" | "mute" | "unmute" | "deafen" | "undeafen" | "mention";

const KEY = "macacall-sounds";

export function soundsEnabled() {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(KEY) !== "0";
}

export function setSoundsEnabled(value: boolean) {
  localStorage.setItem(KEY, value ? "1" : "0");
}

// [frequência inicial, frequência final, início (s), duração (s)]
const NOTES: Record<SoundKind, [number, number, number, number][]> = {
  join: [
    [659, 659, 0, 0.09],
    [880, 880, 0.09, 0.14],
  ],
  leave: [
    [880, 880, 0, 0.09],
    [587, 587, 0.09, 0.16],
  ],
  mute: [[520, 330, 0, 0.12]],
  unmute: [[330, 520, 0, 0.12]],
  deafen: [
    [440, 300, 0, 0.09],
    [330, 220, 0.1, 0.12],
  ],
  undeafen: [
    [300, 440, 0, 0.09],
    [400, 600, 0.1, 0.12],
  ],
  mention: [
    [988, 988, 0, 0.08],
    [1319, 1319, 0.08, 0.18],
  ],
};

let ctx: AudioContext | null = null;

export function playSound(kind: SoundKind) {
  if (!soundsEnabled()) return;
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime + 0.01;
    for (const [from, to, start, dur] of NOTES[kind]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(from, now + start);
      osc.frequency.linearRampToValueAtTime(to, now + start + dur);
      gain.gain.setValueAtTime(0, now + start);
      gain.gain.linearRampToValueAtTime(0.14, now + start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    }
  } catch {
    // sem Web Audio: fica sem som
  }
}
