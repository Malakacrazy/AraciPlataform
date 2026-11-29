import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { SessionAccount } from '../auth/session-account.decorator';
import type { SessionAccount as SessionAccountType } from '../auth/session-account.interface';
import { AdminOnly } from '../auth/admin-only.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  MeetingsService,
  acceptActionItemSchema,
  firefliesKeySchema,
  meetingLinkSchema,
  type MeetingLinkInput,
} from './meetings.service';

// Chave do Fireflies é da conta (o estúdio), não de uma pessoa -- e dá
// leitura de todas as reuniões gravadas do dono dela. Configurar,
// trocar, remover e forçar sincronização é decisão de admin.
@AdminOnly()
@Controller('v1/integrations/fireflies')
export class FirefliesIntegrationController {
  constructor(private readonly meetingsService: MeetingsService) {}

  @Get()
  async status(@SessionAccount() { accountId }: SessionAccountType) {
    return { data: await this.meetingsService.getStatus(accountId) };
  }

  @Put()
  async save(
    @SessionAccount() { accountId }: SessionAccountType,
    @Body(new ZodValidationPipe(firefliesKeySchema)) body: { apiKey: string },
  ) {
    return { data: await this.meetingsService.saveKey(accountId, body.apiKey) };
  }

  @Delete()
  @HttpCode(204)
  async remove(@SessionAccount() { accountId }: SessionAccountType) {
    await this.meetingsService.deleteKey(accountId);
  }

  @Post('sync')
  async sync(@SessionAccount() { accountId }: SessionAccountType) {
    return { data: await this.meetingsService.sync(accountId) };
  }
}

// Ler, classificar e transformar item de ação em tarefa é trabalho de
// qualquer pessoa da equipe -- mesmo nível das tarefas do projeto.
@Controller('v1/meetings')
export class MeetingsController {
  constructor(private readonly meetingsService: MeetingsService) {}

  @Get()
  async list(
    @SessionAccount() { accountId }: SessionAccountType,
    @Query('unlinked') unlinked?: string,
    @Query('projectId') projectId?: string,
    @Query('clientId') clientId?: string,
    @Query('opportunityId') opportunityId?: string,
  ) {
    const data = await this.meetingsService.listMeetings(accountId, {
      unlinked: unlinked === 'true',
      projectId,
      clientId,
      opportunityId,
    });
    return { data };
  }

  @Patch(':id')
  async link(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(meetingLinkSchema)) input: MeetingLinkInput,
  ) {
    return { data: await this.meetingsService.linkMeeting(accountId, id, input) };
  }

  @Post(':id/action-items/:itemId/accept')
  async accept(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body(new ZodValidationPipe(acceptActionItemSchema)) body: { phaseId: string },
  ) {
    return { data: await this.meetingsService.acceptActionItem(accountId, id, itemId, body.phaseId) };
  }

  @Post(':id/action-items/:itemId/dismiss')
  async dismiss(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    return { data: await this.meetingsService.dismissActionItem(accountId, id, itemId) };
  }
}
