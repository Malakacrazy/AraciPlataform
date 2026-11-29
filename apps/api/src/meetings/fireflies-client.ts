// Cliente mínimo da API GraphQL do Fireflies.ai -- só as duas consultas
// que a integração usa. Sem SDK: é um POST com Bearer, e uma dependência
// a mais não compraria nada.
//
// FIREFLIES_API_URL existe pra o smoke test apontar um stub local (o
// mesmo padrão de "testar a integração sem a conta de verdade" que o
// resto da suíte usa pra Asaas/ZapSign); em produção fica sem definir.
//
// Plano gratuito: 30 req/min e 500 req/dia (docs.fireflies.ai/
// fundamentals/limits). A sincronização faz 1 consulta por execução --
// a lista já traz resumo, participantes e itens de ação.
const DEFAULT_URL = 'https://api.fireflies.ai/graphql';
const TIMEOUT_MS = 20_000;
const PAGE_SIZE = 50; // máximo documentado por consulta
const MAX_PAGES = 4;

export class FirefliesError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface FirefliesTranscript {
  id: string;
  title: string | null;
  date: number | null; // ms desde a época, UTC
  duration: number | null; // minutos
  transcript_url: string | null;
  organizer_email: string | null;
  participants: string[] | null;
  meeting_attendees: { email: string | null }[] | null;
  summary: { overview: string | null; action_items: unknown } | null;
}

function apiUrl(): string {
  return process.env.FIREFLIES_API_URL || DEFAULT_URL;
}

async function query<T>(apiKey: string, gql: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: gql, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new FirefliesError('network', `Não foi possível falar com o Fireflies (${(err as Error).message}).`);
  }
  const body = (await res.json().catch(() => null)) as { data?: T; errors?: { code?: string; message?: string }[] } | null;
  const first = body?.errors?.[0];
  if (first) {
    throw new FirefliesError(first.code ?? 'unknown', first.message ?? 'Erro desconhecido do Fireflies.');
  }
  if (!res.ok || !body?.data) {
    throw new FirefliesError(`http_${res.status}`, `O Fireflies respondeu HTTP ${res.status}.`);
  }
  return body.data;
}

// Usado ao salvar a chave: prova que ela funciona antes de gravar, e
// devolve o e-mail do dono pra tela mostrar "conectado como".
export async function fetchKeyOwnerEmail(apiKey: string): Promise<string | null> {
  const data = await query<{ user: { email: string | null } | null }>(apiKey, 'query { user { email } }');
  return data.user?.email ?? null;
}

const TRANSCRIPTS_QUERY = `
  query Transcripts($fromDate: DateTime, $limit: Int, $skip: Int) {
    transcripts(fromDate: $fromDate, limit: $limit, skip: $skip) {
      id
      title
      date
      duration
      transcript_url
      organizer_email
      participants
      meeting_attendees { email }
      summary { overview action_items }
    }
  }
`;

export async function listTranscriptsSince(apiKey: string, fromDate: Date): Promise<FirefliesTranscript[]> {
  const all: FirefliesTranscript[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await query<{ transcripts: FirefliesTranscript[] | null }>(apiKey, TRANSCRIPTS_QUERY, {
      fromDate: fromDate.toISOString(),
      limit: PAGE_SIZE,
      skip: page * PAGE_SIZE,
    });
    const batch = data.transcripts ?? [];
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return all;
}
