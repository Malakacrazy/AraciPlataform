import { createServer, type Server } from "node:http";
import type { prisma as prismaInstance } from "@araci/db";
import type { ApiFn, ReportFn } from "./types";

// Onda 1 (29 nov 2026): integração Fireflies de ponta a ponta, sem a API
// real. apps/api lê FIREFLIES_API_URL (ver meetings/fireflies-client.ts)
// e este script sobe um stub GraphQL nessa mesma porta antes de disparar
// a sincronização. O stub responde só o que a integração pergunta:
// `user { email }` (validar a chave) e `transcripts(...)`.
//
// O que está em jogo:
// - chave inválida não é gravada; a válida é gravada CIFRADA;
// - reunião com o e-mail do cliente vincula sozinha; com desconhecido,
//   fica na fila "sem vínculo";
// - resumo que chega depois completa a reunião já importada;
// - item de ação vira tarefa uma vez só (clique duplo não duplica);
// - staff não-admin não mexe na chave da conta.
const VALID_KEY = "ff-valid-key-smoke-123456";

export async function runFirefliesChecks({
  api,
  api2,
  report,
  prisma,
  clientId,
  projectId,
  firstPhase,
}: {
  api: ApiFn;
  api2: ApiFn;
  report: ReportFn;
  prisma: typeof prismaInstance;
  clientId: string;
  projectId: string;
  firstPhase: { id: string };
}) {
  const stubUrl = process.env.FIREFLIES_API_URL;
  if (!stubUrl || !/^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(stubUrl)) {
    // Falha alto: sem stub, a sincronização bateria na API real do
    // Fireflies com uma chave falsa.
    report("Fireflies: FIREFLIES_API_URL aponta para o stub local (ex.: http://localhost:3999/graphql)", false, stubUrl);
    return;
  }

  // E-mail ATUAL do cliente, lido da API: seções anteriores da suíte (o
  // portal do cliente) trocam o e-mail com que ele nasceu.
  const clientEmail: string = (await api(`/v1/clients/${clientId}`)).body?.data?.email;

  const run = Date.now();
  const linkedId = `ff-${run}-cliente`;
  const unknownId = `ff-${run}-desconhecido`;
  const lgpdId = `ff-${run}-lgpd`;
  // Cliente descartável só pra provar que anonimizar tira o e-mail dele
  // das reuniões (LGPD) -- não reaproveita clientId, que o resto da
  // suíte ainda usa.
  const lgpdEmail = `lgpd-ff-${run}@example.com`;
  const lgpdClientRes = await api("/v1/clients", {
    method: "POST",
    body: JSON.stringify({ name: "Titular LGPD Fireflies", email: lgpdEmail, source: "indicacao" }),
  });
  const lgpdClientId = lgpdClientRes.body?.data?.id;
  let summaryReady = false; // a 2ª reunião só ganha resumo na 2ª sincronização

  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== `Bearer ${VALID_KEY}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ data: null, errors: [{ code: "auth_failed", message: "Invalid API key", friendly: true }] }));
        return;
      }
      const { query } = JSON.parse(raw || "{}") as { query?: string };
      if (query?.includes("transcripts(")) {
        res.end(
          JSON.stringify({
            data: {
              transcripts: [
                {
                  id: linkedId,
                  title: "Revisão do layout da sala",
                  date: Date.now() - 60 * 60 * 1000,
                  duration: 42.5,
                  transcript_url: `https://app.fireflies.ai/view/${linkedId}`,
                  organizer_email: "Giulia@StudioAraci.com.br",
                  participants: [clientEmail.toUpperCase()],
                  meeting_attendees: [{ email: clientEmail }],
                  summary: {
                    overview: "Cliente aprovou o layout com ajustes na bancada.",
                    action_items: "**Giulia**\nEnviar a planta revisada (12:40)\n- Confirmar medida da bancada",
                  },
                },
                {
                  id: unknownId,
                  title: "Conversa com fornecedor",
                  date: Date.now() - 30 * 60 * 1000,
                  duration: 10,
                  transcript_url: null,
                  organizer_email: null,
                  participants: ["alguem-de-fora@example.com"],
                  meeting_attendees: [],
                  summary: summaryReady ? { overview: "Prazo de entrega: 30 dias.", action_items: "" } : null,
                },
                {
                  id: lgpdId,
                  title: "Primeira conversa",
                  date: Date.now() - 20 * 60 * 1000,
                  duration: 15,
                  transcript_url: null,
                  organizer_email: lgpdEmail,
                  participants: [lgpdEmail],
                  meeting_attendees: [],
                  summary: { overview: "Interesse em reforma de cozinha.", action_items: "" },
                },
              ],
            },
          })
        );
        return;
      }
      if (query?.includes("user")) {
        res.end(JSON.stringify({ data: { user: { email: "gravacoes@studioaraci.com.br" } } }));
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ errors: [{ code: "invalid_arguments", message: "stub: consulta inesperada" }] }));
    });
  });
  const port = Number(new URL(stubUrl).port);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  try {
    const staffPutRes = await api2("/v1/integrations/fireflies", { method: "PUT", body: JSON.stringify({ apiKey: VALID_KEY }) });
    report("Fireflies: staff não-admin não configura a chave da conta → 403", staffPutRes.status === 403, staffPutRes.body);

    const badKeyRes = await api("/v1/integrations/fireflies", { method: "PUT", body: JSON.stringify({ apiKey: "chave-errada-123" }) });
    report(
      "Fireflies: chave recusada pelo Fireflies → 422 FIREFLIES_KEY_INVALID, nada gravado",
      badKeyRes.status === 422 && badKeyRes.body?.error?.code === "FIREFLIES_KEY_INVALID",
      badKeyRes.body
    );

    const putRes = await api("/v1/integrations/fireflies", { method: "PUT", body: JSON.stringify({ apiKey: VALID_KEY }) });
    report(
      "Fireflies: chave válida → conectado como o dono da chave",
      putRes.status === 200 && putRes.body?.data?.connected === true && putRes.body?.data?.ownerEmail === "gravacoes@studioaraci.com.br",
      putRes.body
    );
    const cred = await prisma.firefliesCredential.findFirst({ where: { ownerEmail: "gravacoes@studioaraci.com.br" } });
    report(
      "Fireflies: a chave nunca é guardada em texto puro",
      !!cred && !cred.apiKeyEnc.includes(VALID_KEY) && cred.apiKeyEnc !== VALID_KEY,
      cred ? { apiKeyEncLength: cred.apiKeyEnc.length } : null
    );

    const sync1Res = await api("/v1/integrations/fireflies/sync", { method: "POST" });
    report(
      "Fireflies: primeira sincronização importa as 3 reuniões",
      sync1Res.status === 201 && sync1Res.body?.data?.imported === 3,
      sync1Res.body
    );

    const byClientRes = await api(`/v1/meetings?clientId=${clientId}`);
    const linked = byClientRes.body?.data?.find((m: any) => m.title === "Revisão do layout da sala");
    report(
      "Fireflies: e-mail do cliente (em outra caixa) vincula a reunião sozinha, com resumo e itens de ação",
      linked?.clientId === clientId &&
        linked?.linkedAutomatically === true &&
        linked?.overview?.startsWith("Cliente aprovou") &&
        JSON.stringify(linked?.actionItems?.map((i: any) => i.text)) ===
          JSON.stringify(["Enviar a planta revisada", "Confirmar medida da bancada"]),
      linked
    );
    report(
      "Fireflies: a transcrição não é guardada -- só o link pro Fireflies",
      linked?.transcriptUrl?.includes(linkedId) && !("sentences" in (linked ?? {})),
      linked
    );

    const unlinkedRes = await api("/v1/meetings?unlinked=true");
    const unknown = unlinkedRes.body?.data?.find((m: any) => m.title === "Conversa com fornecedor" && m.participants?.includes("alguem-de-fora@example.com"));
    report("Fireflies: participante desconhecido → reunião fica na fila sem vínculo", !!unknown && unknown.clientId === null, unlinkedRes.body?.data?.length);

    summaryReady = true;
    const sync2Res = await api("/v1/integrations/fireflies/sync", { method: "POST" });
    report(
      "Fireflies: resumo gerado depois completa a reunião já importada (nada duplica)",
      sync2Res.body?.data?.imported === 0 && sync2Res.body?.data?.updated === 1,
      sync2Res.body
    );

    // Vincular ao projeto arrasta o cliente junto.
    const linkRes = await api(`/v1/meetings/${unknown?.id}`, { method: "PATCH", body: JSON.stringify({ projectId }) });
    report(
      "Fireflies: vincular a reunião a um projeto preenche o cliente do projeto",
      linkRes.status === 200 && linkRes.body?.data?.projectId === projectId && linkRes.body?.data?.clientId === clientId,
      linkRes.body
    );

    // Garante o projeto na reunião vinculada (o cliente pode ter mais de
    // um projeto ativo em execuções acumuladas).
    if (linked && linked.projectId !== projectId) {
      await api(`/v1/meetings/${linked.id}`, { method: "PATCH", body: JSON.stringify({ projectId }) });
    }
    const [item1, item2] = linked?.actionItems ?? [];
    const acceptBody = JSON.stringify({ phaseId: firstPhase.id });
    const [acceptA, acceptB] = await Promise.all([
      api(`/v1/meetings/${linked?.id}/action-items/${item1?.id}/accept`, { method: "POST", body: acceptBody }),
      api(`/v1/meetings/${linked?.id}/action-items/${item1?.id}/accept`, { method: "POST", body: acceptBody }),
    ]);
    const statuses = [acceptA.status, acceptB.status].sort();
    const createdItem = [acceptA, acceptB].find((r) => r.status === 201)?.body?.data;
    report(
      "Fireflies: dois cliques em 'Criar tarefa' → uma tarefa só (201 + 409)",
      statuses[0] === 201 && statuses[1] === 409 && createdItem?.status === "criada" && !!createdItem?.taskId,
      [acceptA.body, acceptB.body]
    );
    const tasksRes = await api(`/v1/projects/${projectId}/tasks`);
    report(
      "Fireflies: a tarefa criada aparece na fase escolhida com o texto do item",
      tasksRes.body?.data?.some((t: any) => t.id === createdItem?.taskId && t.title === "Enviar a planta revisada" && t.phaseId === firstPhase.id),
      tasksRes.body?.data?.length
    );

    const dismissRes = await api(`/v1/meetings/${linked?.id}/action-items/${item2?.id}/dismiss`, { method: "POST" });
    report("Fireflies: descartar item → status descartada", dismissRes.body?.data?.status === "descartada", dismissRes.body);

    const lgpdBefore = await prisma.meeting.findFirst({ where: { firefliesId: lgpdId } });
    const anonymizeRes = await api(`/v1/clients/${lgpdClientId}/anonymize`, { method: "POST" });
    const lgpdAfter = await prisma.meeting.findFirst({ where: { firefliesId: lgpdId } });
    report(
      "Fireflies/LGPD: anonimizar o cliente tira o e-mail dele das reuniões (participantes e organizador)",
      lgpdBefore?.clientId === lgpdClientId &&
        lgpdBefore?.participants.includes(lgpdEmail) &&
        anonymizeRes.status < 300 &&
        !!lgpdAfter &&
        !lgpdAfter.participants.includes(lgpdEmail) &&
        lgpdAfter.organizerEmail === null,
      { before: lgpdBefore?.participants, after: lgpdAfter?.participants, anonymize: anonymizeRes.status }
    );

    const delRes = await api("/v1/integrations/fireflies", { method: "DELETE" });
    const afterDel = await api("/v1/integrations/fireflies");
    const meetingsAfterDel = await api(`/v1/meetings?clientId=${clientId}`);
    report(
      "Fireflies: desconectar apaga a chave mas mantém as reuniões importadas",
      delRes.status === 204 && afterDel.body?.data?.connected === false && meetingsAfterDel.body?.data?.some((m: any) => m.id === linked?.id),
      afterDel.body
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
