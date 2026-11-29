// Identidade de origem de um produto capturado pelo Captura. A extensão
// manda `location.href` cru, então o mesmo produto chega com URLs
// diferentes conforme o caminho que o usuário fez até a página (link de
// campanha com ?utm_*, anúncio com ?gclid, âncora #reviews). Sem
// normalizar, cada variação virava um Product novo no catálogo -- e,
// como a extensão casa a especificação pelo productId, a linha também se
// duplicava no ambiente.
//
// Só parâmetros de RASTREAMENTO saem. Parâmetros que podem escolher o
// produto (?sku=, ?variant=, ?cor=) ficam: tratar duas cores como "o
// mesmo produto" sobrescreveria o preço de uma com o da outra.
const TRACKING_PARAM =
  /^(utm_[a-z_]+|gclid|gbraid|wbraid|fbclid|msclkid|ttclid|yclid|mc_cid|mc_eid|_ga|_gl|ref|srsltid)$/i;

export function normalizeSourceUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  // Ordem estável: ?a=1&b=2 e ?b=2&a=1 são a mesma página.
  url.searchParams.sort();
  let out = url.toString();
  // "https://loja.com/produto/" e ".../produto" -- mesma página na
  // prática; a barra final só sai quando não há query.
  if (!url.search && out.endsWith('/') && url.pathname !== '/')
    out = out.slice(0, -1);
  return out;
}
