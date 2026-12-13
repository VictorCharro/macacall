"use client";

/**
 * Quem você é, sem conta: um id aleatório gerado uma vez por navegador e o
 * nome que você digitou. Os dois ficam só no localStorage.
 */
const ID_KEY = "macacall-id";
const NAME_KEY = "macacall-name";

export function getIdentity(): string {
  let id = localStorage.getItem(ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(ID_KEY, id);
  }
  return id;
}

export function loadDisplayName(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(NAME_KEY) ?? "";
}

export function saveDisplayName(name: string) {
  localStorage.setItem(NAME_KEY, name);
}
