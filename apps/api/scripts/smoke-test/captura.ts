import type { ApiFn, ReportFn } from "./types";

// Onda 1 (29 nov 2026): o que o Captura faz a cada "Enviar" -- POST
// /v1/products com sourceUrl. O que está em jogo é o catálogo não
// duplicar quando o MESMO item chega por URLs diferentes (link de
// campanha, âncora) ou é reenviado, e o preço antigo não sumir sem rastro.
// URL única por execução: o smoke roda várias vezes no mesmo banco de dev,
// e um sourceUrl fixo acumularia histórico de execuções anteriores.
export async function runCapturaChecks({ api, report }: { api: ApiFn; report: ReportFn }) {
  const base = `https://www.loja-exemplo.com.br/poltrona-${Date.now()}/p`;

  const firstRes = await api("/v1/products", {
    method: "POST",
    body: JSON.stringify({
      name: "Poltrona Captura",
      price: 1500,
      sku: "POL-123",
      unit: "un",
      category: "Móveis",
      sourceUrl: `${base}?utm_source=instagram&utm_campaign=bf#avaliacoes`,
    }),
  });
  const productId = firstRes.body?.data?.id;
  report(
    "Captura: POST /products grava sku/unit e a URL sem rastreamento nem âncora",
    firstRes.status === 201 &&
      firstRes.body?.data?.sku === "POL-123" &&
      firstRes.body?.data?.unit === "un" &&
      firstRes.body?.data?.sourceUrl === base,
    firstRes.body
  );

  const resendRes = await api("/v1/products", {
    method: "POST",
    body: JSON.stringify({ name: "Poltrona Captura", price: 1390, sourceUrl: `${base}?gclid=abc` }),
  });
  report(
    "Captura: reenviar o mesmo item por outro link (gclid) atualiza o MESMO produto, não duplica",
    resendRes.body?.data?.id === productId && Number(resendRes.body?.data?.price) === 1390,
    resendRes.body
  );

  await api("/v1/products", {
    method: "POST",
    body: JSON.stringify({ name: "Poltrona Captura", price: 1390, sourceUrl: base }),
  });
  const detailRes = await api(`/v1/products/${productId}`);
  const history = detailRes.body?.data?.priceHistory ?? [];
  report(
    "Captura: histórico guarda só MUDANÇAS de preço (1500 → 1390; reenvio com 1390 de novo não gera linha)",
    history.length === 2 &&
      Number(history[0]?.price) === 1390 &&
      Number(history[1]?.price) === 1500 &&
      history.every((h: any) => h.source === "captura"),
    history
  );

  // Dois cliques em "Enviar" ao mesmo tempo: sem o advisory lock, os dois
  // passavam pelo findFirst antes de qualquer um gravar.
  const concurrentUrl = `${base}-concorrente`;
  const concurrent = await Promise.all(
    [1, 2, 3].map(() =>
      api("/v1/products", {
        method: "POST",
        body: JSON.stringify({ name: "Poltrona Concorrente", price: 900, sourceUrl: concurrentUrl }),
      })
    )
  );
  const ids = new Set(concurrent.map((r) => r.body?.data?.id));
  report(
    "Captura: três envios simultâneos do mesmo item criam UM produto só",
    concurrent.every((r) => r.status === 201) && ids.size === 1,
    concurrent.map((r) => r.body?.data?.id ?? r.body)
  );

  const colorsRes = await api("/v1/products", {
    method: "POST",
    body: JSON.stringify({ name: "Poltrona Captura (verde)", price: 1450, sourceUrl: `${base}?cor=verde` }),
  });
  report(
    "Captura: parâmetro que escolhe variante (?cor=) continua sendo produto diferente",
    colorsRes.status === 201 && colorsRes.body?.data?.id !== productId,
    colorsRes.body
  );

  for (const id of [productId, [...ids][0], colorsRes.body?.data?.id]) {
    if (id) await api(`/v1/products/${id}`, { method: "DELETE" });
  }
}
