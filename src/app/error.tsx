"use client";

import { useEffect } from "react";

// Next falls back to a bare, unstyled error screen when a Server Component
// throws and there's no error.tsx in scope -- there wasn't one anywhere in
// the app before this. This one covers everything under the root layout.
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand.png" alt="" width={80} height={80} className="rounded-3xl" />
      <h1 className="text-3xl font-bold text-accent sm:text-4xl">
        Vish, deu ruim
      </h1>
      <p className="max-w-md text-lg text-muted">
        Algo quebrou aqui do nosso lado. Tenta de novo -- se continuar, é
        melhor recarregar a página.
      </p>
      <button
        type="button"
        onClick={reset}
        className="rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground shadow-sm transition hover:brightness-95"
      >
        Tentar de novo
      </button>
      <ErrorDetails error={error} />
    </main>
  );
}

// Mostra o erro de verdade (e copia com a pilha) pra dar pra mandar no chat
// e achar o bug sem precisar reproduzir.
function ErrorDetails({ error }: { error: Error & { digest?: string } }) {
  const text = `${error.name}: ${error.message}${error.digest ? ` (digest ${error.digest})` : ""}`;
  return (
    <div className="flex max-w-xl flex-col items-center gap-2">
      <code className="break-all rounded-lg bg-black/20 px-3 py-2 text-xs text-muted">{text}</code>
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
