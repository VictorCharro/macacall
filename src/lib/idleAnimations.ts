/**
 * Com o MacaCall fora de foco (jogando, outra janela na frente) ou
 * minimizado, pausa as animações infinitas da página (AO VIVO piscando,
 * pisca-pisca do tema, anel de fala...). Animação rodando faz o Chromium
 * redesenhar a janela a cada quadro do monitor, gastando GPU mesmo sem nada
 * mudar de verdade. Vídeo, áudio e transmissão não são afetados.
 */
let started = false;

export function startIdleAnimationPause() {
  if (started || typeof window === "undefined") return;
  started = true;
  const apply = () => {
    const idle = document.hidden || !document.hasFocus();
    if (idle) document.documentElement.dataset.idle = "";
    else delete document.documentElement.dataset.idle;
  };
  window.addEventListener("focus", apply);
  window.addEventListener("blur", apply);
  document.addEventListener("visibilitychange", apply);
  apply();
}
