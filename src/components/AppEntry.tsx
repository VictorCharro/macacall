"use client";

import dynamic from "next/dynamic";

// O app vive todo no navegador (nome, id e histórico ficam no localStorage;
// a conexão é LiveKit), então não tem o que renderizar no servidor.
const MacaCallApp = dynamic(
  () => import("@/components/MacaCallApp").then((m) => m.MacaCallApp),
  { ssr: false, loading: () => (
    <div className="flex flex-1 items-center justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand.png" alt="" width={64} height={64} className="animate-pulse rounded-2xl" />
    </div>
  ) },
);

export function AppEntry() {
  return <MacaCallApp />;
}
