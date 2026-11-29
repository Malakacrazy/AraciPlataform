"use server";

import { revalidatePath } from "next/cache";
import { apiFetch } from "@/lib/api";

async function call(path: string, init: RequestInit, fallback: string) {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? fallback);
  }
  return res.status === 204 ? null : res.json();
}

function revalidateMeetingPages(projectId?: string | null) {
  revalidatePath("/reunioes");
  revalidatePath("/team");
  if (projectId) revalidatePath(`/projects/${projectId}`);
}

// --- integração (admin) ---------------------------------------------------

export async function saveFirefliesKey(apiKey: string) {
  await call("integrations/fireflies", { method: "PUT", body: JSON.stringify({ apiKey }) }, "Não foi possível salvar a chave do Fireflies.");
  revalidateMeetingPages();
}

export async function disconnectFireflies() {
  await call("integrations/fireflies", { method: "DELETE" }, "Não foi possível desconectar o Fireflies.");
  revalidateMeetingPages();
}

export async function syncFireflies(): Promise<{ imported: number; updated: number }> {
  const body = await call("integrations/fireflies/sync", { method: "POST" }, "Falha ao sincronizar com o Fireflies.");
  revalidateMeetingPages();
  return body.data;
}

// --- reuniões ---------------------------------------------------------------

export async function linkMeetingToProject(meetingId: string, formData: FormData) {
  const projectId = String(formData.get("projectId") ?? "");
  if (!projectId) throw new Error("Escolha um projeto.");
  await call(`meetings/${meetingId}`, { method: "PATCH", body: JSON.stringify({ projectId }) }, "Não foi possível vincular a reunião.");
  revalidateMeetingPages(projectId);
}

export async function acceptActionItem(projectId: string, meetingId: string, itemId: string, formData: FormData) {
  const phaseId = String(formData.get("phaseId") ?? "");
  if (!phaseId) throw new Error("Escolha a fase da tarefa.");
  await call(
    `meetings/${meetingId}/action-items/${itemId}/accept`,
    { method: "POST", body: JSON.stringify({ phaseId }) },
    "Não foi possível criar a tarefa.",
  );
  revalidateMeetingPages(projectId);
}

export async function dismissActionItem(projectId: string, meetingId: string, itemId: string) {
  await call(`meetings/${meetingId}/action-items/${itemId}/dismiss`, { method: "POST" }, "Não foi possível descartar o item.");
  revalidateMeetingPages(projectId);
}
