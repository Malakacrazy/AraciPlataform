// Armazenamento de arquivos (Onda 1): Supabase Storage via REST, sem SDK
// -- é um POST com a chave de serviço. Primeiro uso: cópia própria da
// imagem de produto capturada pelo Captura (o hotlink da loja quebra
// quando a loja troca a URL).
//
// Chave de serviço do Supabase ignora RLS. Por isso o projeto de storage
// NÃO deve ser o mesmo que hospeda o banco (ver auditoria-2026-08-30.md,
// achado crítico): use um projeto separado, ou o do Realtime. A API só
// precisa de um bucket PÚBLICO (imagem de produto não é dado sensível e
// aparece no link do cliente).
//
// Sem as três variáveis, isStorageConfigured() é false e a cópia
// simplesmente não acontece: a tela continua mostrando o hotlink.
const TIMEOUT_MS = 30_000;

function config() {
  const url = process.env.STORAGE_SUPABASE_URL?.replace(/\/+$/, '');
  const key = process.env.STORAGE_SUPABASE_SERVICE_KEY;
  const bucket = process.env.STORAGE_BUCKET;
  return url && key && bucket ? { url, key, bucket } : null;
}

export function isStorageConfigured(): boolean {
  return config() !== null;
}

export function publicUrlFor(path: string): string {
  const c = config();
  if (!c) throw new Error('Storage não configurado.');
  return `${c.url}/storage/v1/object/public/${c.bucket}/${path}`;
}

// Upsert: o caminho já inclui o hash do conteúdo, então reenviar a mesma
// imagem regrava o mesmo objeto em vez de acumular cópias.
export async function uploadObject(
  path: string,
  bytes: Buffer,
  contentType: string,
): Promise<string> {
  const c = config();
  if (!c) throw new Error('Storage não configurado.');
  const res = await fetch(`${c.url}/storage/v1/object/${c.bucket}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${c.key}`,
      apikey: c.key,
      'Content-Type': contentType,
      'x-upsert': 'true',
      'Cache-Control': 'max-age=31536000',
    },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Storage respondeu HTTP ${res.status}: ${body.slice(0, 200)}`,
    );
  }
  return publicUrlFor(path);
}

// Caminho dentro do bucket a partir da URL pública -- só para URLs do
// NOSSO bucket. Qualquer outra (hotlink de loja, outro projeto) devolve
// null: nunca vira pedido de exclusão.
export function pathFromPublicUrl(publicUrl: string | null): string | null {
  const c = config();
  if (!c || !publicUrl) return null;
  const prefix = `${c.url}/storage/v1/object/public/${c.bucket}/`;
  if (!publicUrl.startsWith(prefix)) return null;
  const path = publicUrl.slice(prefix.length);
  return path && !path.includes('..') ? path : null;
}

// Remove objetos do bucket. Usado pra não deixar cópia órfã quando o
// produto é apagado ou a imagem é trocada.
export async function deleteObjects(paths: string[]): Promise<void> {
  const c = config();
  if (!c || paths.length === 0) return;
  const res = await fetch(`${c.url}/storage/v1/object/${c.bucket}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${c.key}`,
      apikey: c.key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prefixes: paths }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Storage respondeu HTTP ${res.status} ao apagar: ${body.slice(0, 200)}`,
    );
  }
}
