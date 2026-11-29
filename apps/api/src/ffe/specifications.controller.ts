import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  SpecificationsService,
  specificationInputSchema,
  specificationUpdateSchema,
  type SpecificationInput,
  type SpecificationUpdateInput,
} from './specifications.service';
import { SessionAccount } from '../auth/session-account.decorator';
import type { SessionAccount as SessionAccountType } from '../auth/session-account.interface';
import { ZodValidationPipe } from '../common/zod-validation.pipe';

@Controller('v1/areas/:areaId/specifications')
export class AreaSpecificationsController {
  constructor(private readonly specificationsService: SpecificationsService) {}

  @Get()
  async list(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('areaId') areaId: string,
  ) {
    const data = await this.specificationsService.listSpecifications(
      accountId,
      areaId,
    );
    return { data };
  }

  @Post()
  @HttpCode(201)
  async create(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('areaId') areaId: string,
    @Body(new ZodValidationPipe(specificationInputSchema))
    input: SpecificationInput,
  ) {
    const data = await this.specificationsService.createSpecification(
      accountId,
      areaId,
      input,
    );
    return { data };
  }
}

@Controller('v1/specifications')
export class SpecificationsController {
  constructor(private readonly specificationsService: SpecificationsService) {}

  @Patch(':id')
  async update(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(specificationUpdateSchema))
    input: SpecificationUpdateInput,
  ) {
    const data = await this.specificationsService.updateSpecification(
      accountId,
      id,
      input,
    );
    return { data };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @SessionAccount() { accountId }: SessionAccountType,
    @Param('id') id: string,
  ) {
    await this.specificationsService.deleteSpecification(accountId, id);
  }
}
