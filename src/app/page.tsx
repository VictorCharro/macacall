import Link from "next/link";
import { redirect } from "next/navigation";
import { getCachedUser } from "@/lib/supabase/server";
import { guestSignIn } from "@/app/actions/auth";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const {
    data: { user },
  } = await getCachedUser();

  if (user) redirect("/bandos");

  const { error } = await searchParams;

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-10 text-center">
      <span className="text-7xl">🐵</span>
      <h1 className="text-4xl font-bold text-accent sm:text-5xl">MacaCall</h1>
      <p className="max-w-md text-lg text-muted">
        O bando todo numa chamada só: voz, vídeo e tela compartilhada em alta
        qualidade. Sem criar conta: digita seu nome e entra.
      </p>

      <form
        action={guestSignIn}
        className="flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-border bg-card p-6 text-left shadow-sm"
      >
        <input type="hidden" name="next" value="/bandos" />
        <input type="hidden" name="errorPage" value="/" />
        {error && (
          <p className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
        )}
        <label className="flex flex-col gap-1 text-sm font-medium text-accent">
          Como quer ser chamado?
          <input
            type="text"
            name="username"
            required
            minLength={3}
            maxLength={24}
            autoFocus
            placeholder="MacacoVoador123"
            className="rounded-lg border border-border bg-background px-3 py-2 text-foreground outline-none focus:border-primary"
          />
        </label>
        <button
          type="submit"
          className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:brightness-95"
        >
          Entrar 🍌
        </button>
        <p className="text-center text-xs text-muted">
          Ganhou um link de sala de um amigo? É só abrir ele direto.
        </p>
      </form>

      <p className="text-sm text-muted">
        Já tem conta com email?{" "}
        <Link href="/login" className="font-semibold text-secondary">
          Entrar
        </Link>
      </p>
    </main>
  );
}
