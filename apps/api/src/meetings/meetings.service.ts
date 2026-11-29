import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { ApiError, NotFoundError } from '../common/api-error';
import { TasksService } from '../erp/tasks.service';
import { decryptRefreshToken, encryptRefreshToken } from '../office/google-credential-crypto';
import { parseActionItems } from './action-items';
import { FirefliesError, fetchKeyOwnerEmail, listTranscriptsSince, type FirefliesTranscript } from './fireflies-client';

export const firefliesKeySchema = z.object({ apiKey: z.string().trim().min(10).max(500) });

export const meetingLinkSchema = z.object({
  clientId: z.string().min(1).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  opportunityId: z.string().min(1).nullable().optional(),
});
export type MeetingLinkInput = z.infer<typeof meetingLinkSchema>;

export const acceptActionItemSchema = z.object({ phaseId: z.string().min(1) });

// Primeira sincronização olha 30 dias pra trás; as seguintes recomeçam
// 2 dias antes da última, porque o resumo de uma reunião pode ser gerado
// horas depois dela (e a transcrição já listada antes de ter resumo
// precisa ser revisitada).
const FIRST_SYNC_LOOKBACK_DAYS = 30;
const RESYNC_OVERLAP_DAYS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

const meetingInclude = {
  actionItems: { orderBy: { order: 'asc' as const } },
  client: { select: { id: true, name: true } },
  project: { select: { id: true, name: true } },
  opportunity: { select: { id: true, title: true } },
};

@Injectable()
export class MeetingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasksService: TasksService,
  ) {}

  // ---- credencial -------------------------------------------------------

  async getStatus(accountId: string) {
    const cred = await this.prisma.db.firefliesCredential.findUnique({ where: { accountId } });
    if (!cred) return { connected: false as const };
    return {
      connected: true as const,
      ownerEmail: cred.ownerEmail,
      lastSyncedAt: cred.lastSyncedAt,
      lastSyncError: cred.lastSyncError,
    };
  }

  // Valida a chave contra o próprio Fireflies antes de gravar -- uma chave
  // errada salva só apareceria como erro na próxima sincronização, 30 min
  // depois, longe de quem colou a chave.
  async saveKey(accountId: string, apiKey: string) {
    let ownerEmail: string | null;
    try {
      ownerEmail = await fetchKeyOwnerEmail(apiKey);
    } catch (err) {
      const message = err instanceof FirefliesError ? err.message : 'Falha ao validar a chave.';
      throw new ApiError('FIREFLIES_KEY_INVALID', `O Fireflies recusou esta chave: ${message}`, 422);
    }
    const enc = encryptRefreshToken(apiKey);
    const data = { apiKeyEnc: enc.ciphertext, apiKeyIv: enc.iv, apiKeyTag: enc.tag, ownerEmail, lastSyncError: null };
    await this.prisma.db.firefliesCredential.upsert({
      where: { accountId },
      create: { accountId, ...data },
      update: data,
    });
    return this.getStatus(accountId);
  }

  // Desconectar apaga só a chave. As reuniões já importadas ficam --
  // são registro do projeto, não espelho do Fireflies.
  async deleteKey(accountId: string) {
    await this.prisma.db.firefliesCredential.deleteMany({ where: { accountId } });
  }

  // ---- sincronização ----------------------------------------------------

  listAccountsWithCredential() {
    return this.prisma.db.firefliesCredential.findMany({ select: { accountId: true } });
  }

  async sync(accountId: string): Promise<{ imported: number; updated: number }> {
    const cred = await this.prisma.db.firefliesCredential.findUnique({ where: { accountId } });
    if (!cred) {
      throw new ApiError('FIREFLIES_NOT_CONFIGURED', 'Conecte o Fireflies em Equipe antes de sincronizar.', 422);
    }
    const apiKey = decryptRefreshToken({ ciphertext: cred.apiKeyEnc, iv: cred.apiKeyIv, tag: cred.apiKeyTag });
    const startedAt = new Date();
    const fromDate = cred.lastSyncedAt
      ? new Date(cred.lastSyncedAt.getTime() - RESYNC_OVERLAP_DAYS * DAY_MS)
      : new Date(startedAt.getTime() - FIRST_SYNC_LOOKBACK_DAYS * DAY_MS);

    let transcripts: FirefliesTranscript[];
    try {
      transcripts = await listTranscriptsSince(apiKey, fromDate);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.db.firefliesCredential.update({ where: { accountId }, data: { lastSyncError: message } });
      throw new ApiError('FIREFLIES_SYNC_FAILED', `Sincronização com o Fireflies falhou: ${message}`, 502);
    }

    const staffEmails = new Set(
      (await this.prisma.db.user.findMany({ where: { accountId }, select: { email: true } })).map((u) =>
        u.email.toLowerCase(),
      ),
    );

    let imported = 0;
    let updated = 0;
    for (const t of transcripts) {
      const result = await this.upsertTranscript(accountId, t, staffEmails);
      if (result === 'imported') imported++;
      if (result === 'updated') updated++;
    }

    await this.prisma.db.firefliesCredential.update({
      where: { accountId },
      data: { lastSyncedAt: startedAt, lastSyncError: null },
    });
    return { imported, updated };
  }

  private async upsertTranscript(
    accountId: string,
    t: FirefliesTranscript,
    staffEmails: Set<string>,
  ): Promise<'imported' | 'updated' | 'unchanged'> {
    const overview = t.summary?.overview?.trim() || null;
    const items = parseActionItems(t.summary?.action_items);
    const existing = await this.prisma.db.meeting.findUnique({
      where: { accountId_firefliesId: { accountId, firefliesId: t.id } },
      select: { id: true, overview: true, _count: { select: { actionItems: true } } },
    });

    if (existing) {
      // Só completa o que faltava (resumo gerado depois da primeira
      // passada). Nunca sobrescreve vínculo nem itens já decididos.
      if (existing.overview || !overview) return 'unchanged';
      await this.prisma.db.meeting.update({
        where: { id: existing.id },
        data: {
          overview,
          ...(existing._count.actionItems === 0
            ? { actionItems: { create: items.map((text, order) => ({ text, order })) } }
            : {}),
        },
      });
      return 'updated';
    }

    const participants = collectEmails(t);
    const link = await this.matchMeeting(accountId, participants, staffEmails);
    try {
      await this.prisma.db.meeting.create({
        data: {
          accountId,
          firefliesId: t.id,
          title: t.title?.trim() || 'Reunião sem título',
          date: t.date ? new Date(t.date) : new Date(),
          durationMinutes: t.duration ?? null,
          overview,
          transcriptUrl: t.transcript_url ?? null,
          organizerEmail: t.organizer_email?.toLowerCase() ?? null,
          participants,
          ...link,
          linkedAutomatically: !!link.clientId,
          actionItems: { create: items.map((text, order) => ({ text, order })) },
        },
      });
    } catch (err) {
      // Duas sincronizações ao mesmo tempo (cron + botão): a outra já
      // importou. @@unique([accountId, firefliesId]) garante uma só.
      if ((err as { code?: string }).code === 'P2002') return 'unchanged';
      throw err;
    }
    return 'imported';
  }

  // Vínculo automático só quando não há ambiguidade: os participantes de
  // fora do estúdio batem com EXATAMENTE um Client. Daí, projeto se o
  // cliente tem um único projeto ativo; oportunidade se tem uma única em
  // aberto. Qualquer dúvida fica sem vínculo pra alguém decidir -- um
  // resumo de reunião no projeto errado é pior que nenhum.
  private async matchMeeting(accountId: string, participants: string[], staffEmails: Set<string>) {
    const external = participants.filter((e) => !staffEmails.has(e));
    if (external.length === 0) return {};
    const clients = await this.prisma.db.client.findMany({
      where: { accountId, email: { in: external } },
      select: {
        id: true,
        projects: { where: { status: 'ativo' }, select: { id: true } },
        opportunities: { where: { wonAt: null, lostAt: null }, select: { id: true } },
      },
    });
    if (clients.length !== 1) return {};
    const [client] = clients;
    return {
      clientId: client.id,
      projectId: client.projects.length === 1 ? client.projects[0].id : null,
      opportunityId: client.opportunities.length === 1 ? client.opportunities[0].id : null,
    };
  }

  // ---- leitura / vínculo manual -----------------------------------------

  listMeetings(
    accountId: string,
    filter: { unlinked?: boolean; projectId?: string; clientId?: string; opportunityId?: string },
  ) {
    return this.prisma.db.meeting.findMany({
      where: {
        accountId,
        ...(filter.unlinked ? { clientId: null } : {}),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.clientId ? { clientId: filter.clientId } : {}),
        ...(filter.opportunityId ? { opportunityId: filter.opportunityId } : {}),
      },
      include: meetingInclude,
      orderBy: { date: 'desc' },
      take: 100,
    });
  }

  private async getMeeting(accountId: string, id: string) {
    const meeting = await this.prisma.db.meeting.findFirst({ where: { id, accountId }, include: meetingInclude });
    if (!meeting) throw new NotFoundError('Reunião');
    return meeting;
  }

  // Vincular a um projeto ou oportunidade arrasta o cliente junto -- os
  // três precisam contar a mesma história, e quem classifica na tela
  // escolhe o mais específico.
  async linkMeeting(accountId: string, id: string, input: MeetingLinkInput) {
    await this.getMeeting(accountId, id);
    const data: { clientId?: string | null; projectId?: string | null; opportunityId?: string | null } = {};

    if (input.projectId !== undefined) {
      if (input.projectId === null) data.projectId = null;
      else {
        const project = await this.prisma.db.project.findFirst({
          where: { id: input.projectId, accountId },
          select: { id: true, clientId: true },
        });
        if (!project) throw new NotFoundError('Projeto');
        data.projectId = project.id;
        data.clientId = project.clientId;
      }
    }
    if (input.opportunityId !== undefined) {
      if (input.opportunityId === null) data.opportunityId = null;
      else {
        const opp = await this.prisma.db.opportunity.findFirst({
          where: { id: input.opportunityId, client: { accountId } },
          select: { id: true, clientId: true },
        });
        if (!opp) throw new NotFoundError('Oportunidade');
        if (data.clientId && data.clientId !== opp.clientId) {
          throw new ApiError('MEETING_LINK_MISMATCH', 'Projeto e oportunidade são de clientes diferentes.', 422);
        }
        data.opportunityId = opp.id;
        data.clientId = opp.clientId;
      }
    }
    if (input.clientId !== undefined && data.clientId === undefined) {
      if (input.clientId === null) {
        Object.assign(data, { clientId: null, projectId: null, opportunityId: null });
      } else {
        const client = await this.prisma.db.client.findFirst({ where: { id: input.clientId, accountId }, select: { id: true } });
        if (!client) throw new NotFoundError('Cliente');
        data.clientId = client.id;
      }
    }

    return this.prisma.db.meeting.update({
      where: { id },
      data: { ...data, linkedAutomatically: false },
      include: meetingInclude,
    });
  }

  // ---- itens de ação ----------------------------------------------------

  private async getActionItem(accountId: string, meetingId: string, itemId: string) {
    const meeting = await this.getMeeting(accountId, meetingId);
    const item = meeting.actionItems.find((i) => i.id === itemId);
    if (!item) throw new NotFoundError('Item de ação');
    return { meeting, item };
  }

  // O claim (pendente -> criada) acontece ANTES de criar a Task, num
  // updateMany condicional: dois cliques em "Criar tarefa" não geram duas
  // tarefas. Se criar a Task falhar, o item volta a pendente.
  async acceptActionItem(accountId: string, meetingId: string, itemId: string, phaseId: string) {
    const { meeting, item } = await this.getActionItem(accountId, meetingId, itemId);
    if (!meeting.projectId) {
      throw new ApiError('MEETING_NOT_LINKED_TO_PROJECT', 'Vincule a reunião a um projeto antes de criar tarefas.', 422);
    }
    const claim = await this.prisma.db.meetingActionItem.updateMany({
      where: { id: item.id, status: 'pendente' },
      data: { status: 'criada' },
    });
    if (claim.count === 0) {
      throw new ApiError('ACTION_ITEM_ALREADY_HANDLED', 'Este item já virou tarefa ou foi descartado.', 409);
    }
    try {
      const task = await this.tasksService.createTask(accountId, meeting.projectId, phaseId, { title: item.text.slice(0, 300) });
      return this.prisma.db.meetingActionItem.update({ where: { id: item.id }, data: { taskId: task.id } });
    } catch (err) {
      await this.prisma.db.meetingActionItem.update({ where: { id: item.id }, data: { status: 'pendente' } });
      throw err;
    }
  }

  async dismissActionItem(accountId: string, meetingId: string, itemId: string) {
    const { item } = await this.getActionItem(accountId, meetingId, itemId);
    const claim = await this.prisma.db.meetingActionItem.updateMany({
      where: { id: item.id, status: 'pendente' },
      data: { status: 'descartada' },
    });
    if (claim.count === 0) {
      throw new ApiError('ACTION_ITEM_ALREADY_HANDLED', 'Este item já virou tarefa ou foi descartado.', 409);
    }
    return this.prisma.db.meetingActionItem.findUnique({ where: { id: item.id } });
  }
}

function collectEmails(t: FirefliesTranscript): string[] {
  const all = [
    ...(t.participants ?? []),
    ...(t.meeting_attendees ?? []).map((a) => a.email),
    t.organizer_email,
  ];
  return [...new Set(all.filter((e): e is string => typeof e === 'string' && e.includes('@')).map((e) => e.trim().toLowerCase()))];
}
