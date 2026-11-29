"use client";

import { useState, useTransition } from "react";
import type { FirefliesStatus } from "@/lib/types";
import { disconnectFireflies, saveFirefliesKey, syncFireflies } from "./actions";

// Chave da CONTA (o estúdio), não pessoal -- por isso fica numa seção
// própria de /team, só pra admin, e não junto da chave de API/Google de
// cada pessoa. A chave nunca volta do servidor depois de salva.
export function FirefliesPanel({ status }: { status: FirefliesStatus }) {
  const [apiKey, setApiKey] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function run(fn: () => Promise<string | null>) {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      try {
        setMessage(await fn());
      } catch (e) {
        setError(e instanceof Error ? e.message : "Erro desconhecido.");
      }
    });
  }

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-center justify-between">
        <h2 className="font-medium text-zinc-900 dark:text-zinc-50">Fireflies (notas de reunião)</h2>
        <span className="text-xs text-zinc-400 dark:text-zinc-600">{status.connected ? "Conectado" : "Desconectado"}</span>
      </div>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Importa resumo e itens de ação das reuniões gravadas a cada 30 minutos. A transcrição fica só no Fireflies.
        Avise o cliente que a reunião é gravada.
      </p>

      {status.connected && (
        <div className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
          <p>Conta: {status.ownerEmail ?? "—"}</p>
          <p>
            Última sincronização:{" "}
            {status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleString("pt-BR") : "ainda não sincronizou"}
          </p>
          {status.lastSyncError && <p className="text-red-600 dark:text-red-400">Erro: {status.lastSyncError}</p>}
        </div>
      )}

      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {message && <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{message}</p>}

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await saveFirefliesKey(apiKey);
            setApiKey("");
            return "Chave salva e validada.";
          });
        }}
      >
        <input
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={status.connected ? "Trocar chave de API" : "Chave de API (app.fireflies.ai → Integrations → Fireflies API)"}
          className="flex-1 rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:text-zinc-50"
        />
        <button
          type="submit"
          disabled={isPending || apiKey.trim().length < 10}
          className="rounded-md bg-zinc-900 px-2 py-1 text-xs text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900"
        >
          Salvar
        </button>
      </form>

      {status.connected && (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(async () => {
                const { imported, updated } = await syncFireflies();
                return `${imported} reunião(ões) nova(s), ${updated} atualizada(s).`;
              })
            }
            className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
          >
            Sincronizar agora
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(async () => {
                await disconnectFireflies();
                return "Desconectado. As reuniões já importadas continuam na plataforma.";
              })
            }
            className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-red-600 disabled:opacity-50 dark:border-zinc-700 dark:text-red-400"
          >
            Desconectar
          </button>
        </div>
      )}
    </section>
  );
}
