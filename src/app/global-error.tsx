"use client";

// Only fires if the root layout itself throws -- error.tsx (a sibling in
// this same folder) can't catch that since it renders *inside* the layout.
// Has to render its own <html>/<body> since the layout that would normally
// provide them is what failed.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="pt-BR">
      <body className="flex min-h-screen flex-col items-center justify-center gap-6 bg-white px-6 text-center text-black">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand.png" alt="" width={80} height={80} className="rounded-3xl" />
        <h1 className="text-3xl font-bold sm:text-4xl">Vish, deu ruim</h1>
        <p className="max-w-md text-lg text-neutral-600">
          Algo quebrou aqui do nosso lado. Tenta de novo -- se continuar, é
          melhor recarregar a página.
        </p>
        <button
          type="button"
          onClick={reset}
          className="rounded-full bg-black px-6 py-3 font-semibold text-white shadow-sm transition hover:opacity-90"
        >
          Tentar de novo
        </button>
      <ErrorDetails error={error} />
      </body>
    </html>
  );
}

// Mostra o erro de verdade (e copia com a pilha) pra dar pra mandar no chat
// e achar o bug sem precisar reproduzir.
function ErrorDetails({ error }: { error: Error & { digest?: string } }) {
  const text = `${error.name}: ${error.message}${error.digest ? ` (digest ${error.digest})` : ""}`;
  return (
    <div className="flex max-w-xl flex-col items-center gap-2">
      <code className="break-all rounded-lg bg-black/20 px-3 py-2 text-xs text-neutral-600">{text}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(`${text}\n\n${error.stack ?? ""}`)
            .catch(() => {});
        }}
        className="text-xs font-semibold underline opacity-70 hover:opacity-100"
      >
        Copiar detalhes do erro
      </button>
    </div>
  );
}
