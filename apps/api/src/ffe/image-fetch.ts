import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';

// Baixa a imagem de produto que o Captura capturou da loja, pra guardar
// cópia própria (ver product-image-mirror.service.ts). A URL vem do
// navegador de quem usa a extensão -- ou seja, é entrada não confiável
// que o SERVIDOR vai buscar. Sem guarda, isso é SSRF: um imageUrl
// apontando pra http://araci-api:10000/..., pra rede interna do Render ou
// pro endpoint de metadados da nuvem (169.254.169.254) faria a API buscar
// e guardar o conteúdo.
//
// A checagem é no IP RESOLVIDO, dentro do `lookup` de cada conexão (não
// numa resolução separada antes do fetch): assim não há janela de DNS
// rebinding entre "checou" e "conectou", e cada redirect passa pela mesma
// regra.
export class ImageFetchError extends Error {}

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const ALLOWED_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

function ipv4ToInt(ip: string): number {
  return (
    ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0
  );
}

function inV4Range(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], // "esta rede"
  ['10.0.0.0', 8], // privada
  ['100.64.0.0', 10], // CGNAT -- redes internas de provedor
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, inclui metadados da nuvem
  ['172.16.0.0', 12], // privada
  ['192.0.0.0', 24],
  ['192.168.0.0', 16], // privada
  ['198.18.0.0', 15], // benchmark
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reservada + broadcast
];

// true = endereço que um servidor nunca deveria buscar a pedido de um
// usuário. Na dúvida (formato inesperado), bloqueia.
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4)
    return V4_BLOCKED.some(([base, bits]) => inV4Range(ip, base, bits));
  if (family !== 6) return true;
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return (
    v6.startsWith('fc') ||
    v6.startsWith('fd') || // unique local
    v6.startsWith('fe8') ||
    v6.startsWith('fe9') ||
    v6.startsWith('fea') ||
    v6.startsWith('feb') || // link-local
    v6.startsWith('ff') // multicast
  );
}

// Só pro smoke test, que serve a imagem de um stub em localhost. Nunca
// definir em produção (ver ALLOWED_ABSENT em scripts/check-deploy-config.mjs).
function allowPrivateHosts(): boolean {
  return process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS === 'true';
}

const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses;
    const blocked = list.find((a) => isPrivateAddress(a.address));
    if (blocked && !allowPrivateHosts()) {
      return callback(
        new ImageFetchError(
          `Endereço não permitido para imagem (${blocked.address}).`,
        ),
        '',
        0,
      );
    }
    if ((options as { all?: boolean }).all) {
      return callback(null, list);
    }
    return callback(null, list[0].address, list[0].family);
  });
};

export interface FetchedImage {
  bytes: Buffer;
  contentType: string;
  extension: string;
}

function requestOnce(
  url: URL,
): Promise<{ redirect?: string; image?: FetchedImage }> {
  return new Promise((resolve, reject) => {
    // IP literal na URL não passa pelo lookup -- checa aqui.
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) && isPrivateAddress(literal) && !allowPrivateHosts()) {
      return reject(
        new ImageFetchError(`Endereço não permitido para imagem (${literal}).`),
      );
    }
    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        lookup: guardedLookup,
        timeout: TIMEOUT_MS,
        headers: {
          'User-Agent': 'AraciPlataforma/1.0 (copia de imagem de produto)',
          Accept: 'image/*',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({
            redirect: new URL(res.headers.location, url).toString(),
          });
        }
        if (status !== 200) {
          res.resume();
          return reject(
            new ImageFetchError(
              `A loja respondeu HTTP ${status} para a imagem.`,
            ),
          );
        }
        const contentType = String(res.headers['content-type'] ?? '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const extension = ALLOWED_TYPES[contentType];
        if (!extension) {
          res.resume();
          return reject(
            new ImageFetchError(
              `Conteúdo não é uma imagem suportada (${contentType || 'sem content-type'}).`,
            ),
          );
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > MAX_BYTES) {
          res.resume();
          return reject(new ImageFetchError('Imagem maior que 5 MB.'));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_BYTES) {
            req.destroy(new ImageFetchError('Imagem maior que 5 MB.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({
            image: { bytes: Buffer.concat(chunks), contentType, extension },
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('timeout', () =>
      req.destroy(new ImageFetchError('Tempo esgotado baixando a imagem.')),
    );
    req.on('error', (err) =>
      reject(
        err instanceof ImageFetchError ? err : new ImageFetchError(err.message),
      ),
    );
  });
}

export async function fetchImageSafely(rawUrl: string): Promise<FetchedImage> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ImageFetchError('URL de imagem inválida.');
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new ImageFetchError(
        `Protocolo não permitido para imagem (${url.protocol}).`,
      );
    }
    const result = await requestOnce(url);
    if (result.image) return result.image;
    url = new URL(result.redirect!);
  }
  throw new ImageFetchError('Redirecionamentos demais ao baixar a imagem.');
}
