import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { runWithCronLock } from '../common/cron-lock';
import { MeetingsService } from './meetings.service';

// Polling em vez de webhook: a documentação do Fireflies não garante
// webhook no plano gratuito, e polling a cada 30 min cabe folgado no
// limite gratuito (500 req/dia; 48 execuções × 1 consulta). Falha de uma
// conta não impede as outras -- o erro fica em
// FirefliesCredential.lastSyncError pra tela de Equipe mostrar.
@Injectable()
export class FirefliesSyncCron {
  private readonly logger = new Logger(FirefliesSyncCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meetingsService: MeetingsService,
  ) {}

  @Cron(CronExpression.EVERY_30_MINUTES)
  async syncAll() {
    await runWithCronLock(this.prisma, 'fireflies-sync', this.logger, async () => {
      const accounts = await this.meetingsService.listAccountsWithCredential();
      for (const { accountId } of accounts) {
        try {
          const { imported, updated } = await this.meetingsService.sync(accountId);
          if (imported || updated) this.logger.log(`Conta ${accountId}: ${imported} reunião(ões) nova(s), ${updated} atualizada(s).`);
        } catch (err) {
          this.logger.warn(`Conta ${accountId}: ${(err as Error).message}`);
        }
      }
    });
  }
}
