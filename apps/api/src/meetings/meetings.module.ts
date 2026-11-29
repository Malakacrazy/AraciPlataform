import { Module } from '@nestjs/common';
import { ErpModule } from '../erp/erp.module';
import { FirefliesIntegrationController, MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';
import { FirefliesSyncCron } from './fireflies-sync.cron';

@Module({
  imports: [ErpModule], // TasksService: item de ação vira tarefa
  controllers: [FirefliesIntegrationController, MeetingsController],
  providers: [MeetingsService, FirefliesSyncCron],
})
export class MeetingsModule {}
