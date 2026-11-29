import Link from "next/link";
import type { Meeting, Project, ProjectPhase } from "@/lib/types";
import { STAGE_LABELS } from "@/lib/pep-stages";
import { acceptActionItem, dismissActionItem, linkMeetingToProject } from "./actions";

const STATUS_LABEL: Record<string, string> = { criada: "virou tarefa", descartada: "descartado" };

// Server component: os botões são <form action> com server action, sem
// JS no cliente. Dois modos:
// - na tela do projeto (phases presente): itens de ação viram tarefa na
//   fase escolhida;
// - em /reunioes (projects presente): reunião sem projeto pode ser
//   vinculada a um.
export function MeetingCard({
  meeting,
  phases,
  projects,
}: {
  meeting: Meeting;
  phases?: ProjectPhase[];
  projects?: Pick<Project, "id" | "name">[];
}) {
  const contracted = phases?.filter((p) => p.contracted) ?? [];
  return (
    <article className="rounded-md border border-zinc-200 p-3 text-sm dark:border-zinc-800">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium text-zinc-900 dark:text-zinc-50">{meeting.title}</h3>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          {new Date(meeting.date).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
          {meeting.durationMinutes ? ` · ${Math.round(meeting.durationMinutes)} min` : ""}
        </span>
      </div>

      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        {meeting.project ? (
          <Link href={`/projects/${meeting.project.id}`} className="hover:underline">
            {meeting.project.name}
          </Link>
        ) : meeting.client ? (
          <Link href={`/clients/${meeting.client.id}`} className="hover:underline">
            {meeting.client.name}
          </Link>
        ) : (
          "Sem vínculo"
        )}
        {meeting.linkedAutomatically && " · vinculada pelo e-mail do participante"}
        {meeting.transcriptUrl && (
          <>
            {" · "}
            <a href={meeting.transcriptUrl} target="_blank" rel="noreferrer" className="underline">
              abrir no Fireflies
            </a>
          </>
        )}
      </p>

      {meeting.overview ? (
        <p className="mt-2 whitespace-pre-line text-zinc-700 dark:text-zinc-300">{meeting.overview}</p>
      ) : (
        <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-600">Resumo ainda não gerado pelo Fireflies.</p>
      )}

      {meeting.actionItems.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {meeting.actionItems.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              <span className={item.status === "pendente" ? "text-zinc-900 dark:text-zinc-50" : "text-zinc-400 line-through dark:text-zinc-600"}>
                {item.text}
              </span>
              {item.status !== "pendente" && (
                <span className="text-xs text-zinc-400 dark:text-zinc-600">({STATUS_LABEL[item.status]})</span>
              )}
              {item.status === "pendente" && meeting.projectId && contracted.length > 0 && (
                <>
                  <form action={acceptActionItem.bind(null, meeting.projectId, meeting.id, item.id)} className="flex gap-1">
                    <select
                      name="phaseId"
                      defaultValue={contracted.find((p) => !p.approvedAt)?.id ?? contracted[0].id}
                      className="rounded border border-zinc-300 bg-transparent px-1 py-0.5 text-xs dark:border-zinc-700"
                    >
                      {contracted.map((p) => (
                        <option key={p.id} value={p.id}>
                          {STAGE_LABELS[p.stage] ?? p.stage}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className="text-xs text-zinc-700 underline dark:text-zinc-300">
                      Criar tarefa
                    </button>
                  </form>
                  <form action={dismissActionItem.bind(null, meeting.projectId, meeting.id, item.id)}>
                    <button type="submit" className="text-xs text-zinc-500 hover:text-red-600 dark:text-zinc-400">
                      Descartar
                    </button>
                  </form>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {!meeting.projectId && projects && projects.length > 0 && (
        <form action={linkMeetingToProject.bind(null, meeting.id)} className="mt-3 flex gap-2">
          <select
            name="projectId"
            defaultValue=""
            className="flex-1 rounded border border-zinc-300 bg-transparent px-2 py-1 text-xs dark:border-zinc-700"
          >
            <option value="" disabled>
              Vincular a um projeto…
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="submit" className="rounded-md border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-700">
            Vincular
          </button>
        </form>
      )}
    </article>
  );
}
