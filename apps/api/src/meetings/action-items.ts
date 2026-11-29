// summary.action_items do Fireflies vem tipado como String na
// documentação, descrito como "uma lista de itens de ação", sem exemplo
// de valor. Na prática é texto em linhas, às vezes agrupado por pessoa
// com um cabeçalho em negrito e com o minuto da fala no fim:
//
//   **Giulia**
//   Enviar a planta revisada para o cliente (12:40)
//   - Confirmar medida da bancada
//
// Como o formato não está garantido, aceita também array de strings, e
// trata cabeçalhos só-negrito como agrupador (não como item).
const HEADER_ONLY = /^\*\*[^*]+\*\*:?$/;
const LEADING_BULLET = /^(?:[-*•–]|\d+[.)])\s+/;
const TRAILING_TIMESTAMP = /\s*\(\d{1,2}:\d{2}(?::\d{2})?\)\s*$/;
const MAX_ITEMS = 30;
const MAX_LENGTH = 500;

export function parseActionItems(raw: unknown): string[] {
  const lines: string[] = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === 'string').flatMap((x) => x.split(/\r?\n/))
    : typeof raw === 'string'
      ? raw.split(/\r?\n/)
      : [];

  const items: string[] = [];
  for (const line of lines) {
    let text = line.trim();
    if (!text || HEADER_ONLY.test(text)) continue;
    text = text.replace(LEADING_BULLET, '').replace(TRAILING_TIMESTAMP, '').replace(/\*\*/g, '').trim();
    if (!text) continue;
    if (!items.includes(text)) items.push(text.slice(0, MAX_LENGTH));
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}
