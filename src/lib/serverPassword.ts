"use client";

/**
 * Senha do servidor no navegador (ver lib/serverAuth.ts do lado do servidor):
 * digitada uma vez na tela de senha e guardada no localStorage (no app
 * desktop também, ele carrega o site). Vai em toda chamada às rotas de API
 * pelo cabeçalho `x-macacall-password`.
 *
 * Quando o servidor recusa (senha mudou, ou o servidor ficou sem senha), a
 * senha salva é apagada e o evento `PASSWORD_EVENT` faz o app voltar pra tela
 * de senha.
 */
const KEY = "macacall-server-password";
export const PASSWORD_HEADER = "x-macacall-password";
export const PASSWORD_EVENT = "macacall:password-required";

export type PasswordProblem = "password" | "no-password";

export function loadServerPassword(): string {
  if (typeof window === "undefined") return "";
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveServerPassword(password: string) {
  localStorage.setItem(KEY, password);
}

export function clearServerPassword() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* sem localStorage: nada a apagar */
  }
}

/** Cabeçalho com a senha (codificada: cabeçalho HTTP não aceita acento). */
export function passwordHeaders(password = loadServerPassword()): Record<string, string> {
  return password ? { [PASSWORD_HEADER]: encodeURIComponent(password) } : {};
}

/**
 * Olha a resposta de uma rota de API: se foi recusada por causa da senha,
 * apaga a salva e avisa o app pra mostrar a tela de senha.
 */
export function handlePasswordRejection(res: Response, data: { code?: unknown } | null | undefined) {
  const code = data?.code;
  if ((res.status === 401 && code === "password") || (res.status === 503 && code === "no-password")) {
    if (code === "password") clearServerPassword();
    window.dispatchEvent(new CustomEvent<PasswordProblem>(PASSWORD_EVENT, { detail: code }));
    return true;
  }
  return false;
}
