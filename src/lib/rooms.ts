/**
 * Um servidor só, sem banco de dados: os canais são fixos aqui no código.
 * Canal de voz = uma sala do LiveKit com o mesmo slug. "macacall-lobby" é a
 * sala invisível (só dados, sem áudio/vídeo) onde todo mundo online fica
 * conectado: é dela que vêm a lista de membros, quem está em qual canal de
 * voz e o chat de texto (lib/lobby).
 */
export type ChannelDef = { slug: string; name: string };

export const TEXT_CHANNELS: ChannelDef[] = [
  { slug: "geral", name: "geral" },
  { slug: "jogos", name: "jogos" },
  { slug: "memes", name: "memes" },
  { slug: "links", name: "links" },
];

export const VOICE_CHANNELS: ChannelDef[] = [
  { slug: "voz-geral", name: "Geral" },
  { slug: "jogatina", name: "Jogatina" },
  { slug: "cinema", name: "Cinema" },
  { slug: "reuniao", name: "Reunião" },
];

export const LOBBY_ROOM = "macacall-lobby";

export const NAME_MAX = 24;

/** Salas do LiveKit que dá pra entrar: o lobby e os canais de voz. */
export function isKnownRoom(slug: string): boolean {
  return slug === LOBBY_ROOM || VOICE_CHANNELS.some((c) => c.slug === slug);
}

export function cleanDisplayName(input: string): string {
  return input.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}

