"use client";

import type { ChatMessage } from "@/components/LobbyProvider";
import { playSound } from "@/lib/sounds";

/**
 * Menções com @ no chat. A mensagem leva a lista de quem foi marcado
 * (`mentions: [{id, name}]`) e `mentionAll` pro @todos; o texto continua
 * com "@Nome" escrito, e quem recebe destaca esses trechos.
 */
export const MENTION_ALL = "todos";

export type Mention = { id: string; name: string };

/** Quem o texto marca: "@Nome" de alguém online, e "@todos". */
export function findMentions(
  text: string,
  people: { identity: string; name: string }[],
): { mentions: Mention[]; mentionAll: boolean } {
  const lower = text.toLowerCase();
  const mentions: Mention[] = [];
  for (const p of people) {
    if (!p.name) continue;
    if (lower.includes(`@${p.name.toLowerCase()}`)) mentions.push({ id: p.identity, name: p.name });
  }
  const mentionAll = new RegExp(`(^|\\s)@${MENTION_ALL}(?=$|[\\s.,!?:;])`, "i").test(text);
  return { mentions: mentions.slice(0, 50), mentionAll };
}

export function mentionsMe(msg: ChatMessage, me: string) {
  if (msg.from === me) return false;
  return Boolean(msg.mentionAll || msg.mentions?.some((m) => m.id === me));
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex que acha os "@Nome" marcados nessa mensagem (ou null se nenhum). */
export function mentionRegex(msg: ChatMessage): RegExp | null {
  const names = (msg.mentions ?? []).map((m) => m.name);
  if (msg.mentionAll) names.push(MENTION_ALL);
  if (names.length === 0) return null;
  names.sort((a, b) => b.length - a.length);
  return new RegExp(`(@(?:${names.map(escapeRe).join("|")}))`, "gi");
}

// ---- Notificação ----

let asked = false;

/** Pede permissão de notificação uma vez, no primeiro clique no app. */
export function askNotificationPermissionOnce() {
  if (asked || typeof Notification === "undefined") return;
  asked = true;
  if (Notification.permission === "default") void Notification.requestPermission().catch(() => {});
}

type DesktopFocus = { focusWindow?: () => void };

export function notifyMention(msg: ChatMessage, onOpen: () => void) {
  playSound("mention");
  const visible = document.visibilityState === "visible" && document.hasFocus();
  if (visible || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const body = (msg.text || msg.file?.name || "").slice(0, 140);
    const n = new Notification(`${msg.name} te marcou em #${msg.channel}`, {
      body,
      icon: "/icon.png",
      tag: msg.id,
    });
    n.onclick = () => {
      const desk = (window as unknown as { macacallDesktop?: DesktopFocus }).macacallDesktop;
      desk?.focusWindow?.();
      window.focus();
      onOpen();
      n.close();
    };
  } catch {
    // sem notificação: fica só o som e o destaque
  }
}
