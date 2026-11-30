import { createServer, type Server } from "node:http";
import type { ApiFn, ReportFn } from "./types";

// Onda 1: cópia própria da imagem de produto. O stub faz dois papéis na
// porta de STORAGE_SUPABASE_URL: a "loja" (serve a foto e uma página HTML)
// e o Supabase Storage (recebe o upload). IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS
// precisa estar ligado porque a "loja" é localhost -- a guarda contra SSRF
// em si é coberta pelo jest (image-fetch.spec.ts).
//
// O que está em jogo:
// - a imagem passa a existir fora do site da loja (link não quebra mais);
// - reenviar o mesmo item não sobe a mesma imagem de novo;
// - conteúdo que não é imagem não vai pro bucket público;
// - trocar a imagem não deixa a tela mostrando a cópia antiga.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
// Outra foto (bytes diferentes => hash e caminho diferentes no bucket).
const PNG_OUTRA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 300));
    last = await fn();
  }
  return last;
}

export async function runProductImageChecks({ api, report }: { api: ApiFn; report: ReportFn }) {
  const storageUrl = process.env.STORAGE_SUPABASE_URL?.replace(/\/+$/, "");
  if (
    !storageUrl ||
    !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(storageUrl) ||
    process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS !== "true" ||
    !process.env.STORAGE_SUPABASE_SERVICE_KEY ||
    !process.env.STORAGE_BUCKET
  ) {
    report(
      "Imagem: STORAGE_SUPABASE_URL aponta pro stub local, STORAGE_SUPABASE_SERVICE_KEY/STORAGE_BUCKET definidos e IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS=true",
      false,
      { storageUrl }
    );
    return;
  }
  const bucket = process.env.STORAGE_BUCKET;
  const uploads: { path: string; auth: string | undefined; bytes: Buffer }[] = [];
  const deletes: string[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "GET" && req.url?.startsWith("/loja/poltrona.png")) {
        res.writeHead(200, { "Content-Type": "image/png" });
        return res.end(PNG);
      }
      if (req.method === "GET" && req.url?.startsWith("/loja/pagina")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end("<html>produto esgotado</html>");
      }
      if (req.method === "GET" && req.url?.startsWith("/loja/outra.png")) {
        res.writeHead(200, { "Content-Type": "image/png" });
        return res.end(PNG_OUTRA);
      }
      if (req.method === "DELETE" && req.url === `/storage/v1/object/${bucket}`) {
        const { prefixes } = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { prefixes?: string[] };
        deletes.push(...(prefixes ?? []));
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end("[]");
      }
      const prefix = `/storage/v1/object/${bucket}/`;
      if (req.method === "POST" && req.url?.startsWith(prefix)) {
        uploads.push({ path: req.url.slice(prefix.length), auth: req.headers.authorization, bytes: Buffer.concat(chunks) });
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ Key: `${bucket}/${req.url.slice(prefix.length)}` }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  const port = Number(new URL(storageUrl).port);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  const created: string[] = [];
  try {
    const run = Date.now();
    const imageUrl = `${storageUrl}/loja/poltrona.png?v=${run}`;
    const sourceUrl = `https://www.loja-exemplo.com.br/poltrona-imagem-${run}/p`;
    const createRes = await api("/v1/products", {
      method: "POST",
      body: JSON.stringify({ name: "Poltrona com foto", price: 990, imageUrl, sourceUrl }),
    });
    const productId = createRes.body?.data?.id;
    if (productId) created.push(productId);

    const mirrored = await waitFor(
      () => api(`/v1/products/${productId}`),
      (r) => !!r.body?.data?.imageStoredUrl || !!r.body?.data?.imageMirrorError
    );
    const p = mirrored.body?.data;
    const upload = uploads.find((u) => u.path.includes(productId));
    report(
      "Imagem: a foto capturada é copiada pro storage próprio logo depois de salvar o produto",
      createRes.status === 201 &&
        p?.imageStoredFrom === imageUrl &&
        typeof p?.imageStoredUrl === "string" &&
        p.imageStoredUrl.startsWith(`${storageUrl}/storage/v1/object/public/${bucket}/products/`) &&
        !p?.imageMirrorError,
      p
    );
    report(
      "Imagem: o upload leva os bytes da loja e a chave de serviço (nunca vai pro navegador)",
      !!upload && upload.bytes.equals(PNG) && upload.auth === `Bearer ${process.env.STORAGE_SUPABASE_SERVICE_KEY}`,
      upload ? { path: upload.path, bytes: upload.bytes.length } : uploads.map((u) => u.path)
    );

    const uploadsBefore = uploads.length;
    await api("/v1/products", {
      method: "POST",
      body: JSON.stringify({ name: "Poltrona com foto", price: 990, imageUrl, sourceUrl }),
    });
    await new Promise((r) => setTimeout(r, 1500));
    report(
      "Imagem: reenviar o mesmo item pelo Captura não sobe a mesma imagem de novo",
      uploads.length === uploadsBefore,
      { antes: uploadsBefore, depois: uploads.length }
    );

    // Trocar a foto: a cópia nova entra e a antiga sai do bucket (senão
    // cada troca deixaria um arquivo órfão pra sempre).
    const firstStoredPath = p?.imageStoredUrl?.split(`/public/${bucket}/`)[1];
    const otherUrl = `${storageUrl}/loja/outra.png?v=${run}`;
    await api(`/v1/products/${productId}`, { method: "PATCH", body: JSON.stringify({ imageUrl: otherUrl }) });
    const swapped = await waitFor(
      () => api(`/v1/products/${productId}`),
      (r) => r.body?.data?.imageStoredFrom === otherUrl || !!r.body?.data?.imageMirrorError
    );
    const secondStoredPath = swapped.body?.data?.imageStoredUrl?.split(`/public/${bucket}/`)[1];
    report(
      "Imagem: trocar a foto apaga do bucket a cópia anterior, e só depois que a nova está gravada",
      !!firstStoredPath &&
        !!secondStoredPath &&
        firstStoredPath !== secondStoredPath &&
        deletes.includes(firstStoredPath) &&
        !deletes.includes(secondStoredPath),
      { firstStoredPath, secondStoredPath, deletes }
    );

    const htmlUrl = `${storageUrl}/loja/pagina?v=${run}`;
    const uploadsBeforeHtml = uploads.length;
    const patchRes = await api(`/v1/products/${productId}`, { method: "PATCH", body: JSON.stringify({ imageUrl: htmlUrl }) });
    const afterPatch = await waitFor(
      () => api(`/v1/products/${productId}`),
      (r) => !!r.body?.data?.imageMirrorError
    );
    const q = afterPatch.body?.data;
    report(
      "Imagem: página HTML no lugar da foto não vai pro bucket, e a cópia antiga deixa de valer (tela não mostra imagem errada)",
      patchRes.status === 200 &&
        q?.imageUrl === htmlUrl &&
        q?.imageStoredFrom !== htmlUrl &&
        typeof q?.imageMirrorError === "string" &&
        q.imageMirrorError.includes("não é uma imagem") &&
        uploads.length === uploadsBeforeHtml,
      q
    );

    // Apagar o produto apaga a cópia que ele ainda referencia.
    const delRes = await api(`/v1/products/${productId}`, { method: "DELETE" });
    created.splice(created.indexOf(productId), 1);
    report(
      "Imagem: apagar o produto apaga do bucket a cópia da imagem dele",
      delRes.status === 204 && !!secondStoredPath && deletes.includes(secondStoredPath),
      { delete: delRes.status, deletes }
    );
  } finally {
    for (const id of created) await api(`/v1/products/${id}`, { method: "DELETE" });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
