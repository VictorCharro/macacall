/** Avatar gerado (Dicebear) a partir do id aleatório de cada navegador. */
export function avatarUrl(seed: string) {
  return `https://api.dicebear.com/9.x/thumbs/svg?seed=${encodeURIComponent(seed)}`;
}
