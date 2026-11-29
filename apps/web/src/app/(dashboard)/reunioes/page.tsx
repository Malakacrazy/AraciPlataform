import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { apiGet } from "@/lib/api";
import type { Meeting, Project } from "@/lib/types";
import { MeetingCard } from "@/components/meetings/meeting-card";

// Reuniões importadas do Fireflies. "Sem vínculo" primeiro: é a fila de
// trabalho (reunião cujo participante não bateu com exatamente um
// cliente). Depois, as mais recentes de todos os projetos.
export default async function ReunioesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    redirect("/api/auth/signin");
  }

  const [unlinked, recent, projects] = await Promise.all([
    apiGet<Meeting[]>("meetings?unlinked=true"),
    apiGet<Meeting[]>("meetings"),
    apiGet<Project[]>("projects"),
  ]);
  const activeProjects = projects.filter((p) => p.status === "ativo").map((p) => ({ id: p.id, name: p.name }));
  const linkedRecent = recent.filter((m) => m.clientId);

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-12">
      <div>
        <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">Reuniões</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Resumos e itens de ação vindos do Fireflies. A conexão é configurada por um admin em Equipe.
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium text-zinc-900 dark:text-zinc-50">Sem vínculo ({unlinked.length})</h2>
        {unlinked.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">Nenhuma reunião esperando classificação.</p>
        ) : (
          unlinked.map((m) => <MeetingCard key={m.id} meeting={m} projects={activeProjects} />)
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium text-zinc-900 dark:text-zinc-50">Recentes</h2>
        {linkedRecent.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">Nenhuma reunião vinculada ainda.</p>
        ) : (
          linkedRecent.map((m) => <MeetingCard key={m.id} meeting={m} projects={activeProjects} />)
        )}
      </section>
    </main>
  );
}
