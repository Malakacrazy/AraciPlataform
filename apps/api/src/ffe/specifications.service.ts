import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { NotFoundError } from '../common/api-error';
import { AreasService } from './areas.service';
import { ProductsService } from './products.service';

export const specificationInputSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive().optional(),
  unitPrice: z.number().nonnegative().optional(),
  notes: z.string().max(2000).optional(),
});

export type SpecificationInput = z.infer<typeof specificationInputSchema>;

export const specificationUpdateSchema = z.object({
  quantity: z.number().int().positive().optional(),
  unitPrice: z.number().nonnegative().optional(),
  clientApproved: z.boolean().optional(),
  clientComment: z.string().optional(),
  notes: z.string().max(2000).optional(),
});

export type SpecificationUpdateInput = z.infer<
  typeof specificationUpdateSchema
>;

@Injectable()
export class SpecificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areasService: AreasService,
    private readonly productsService: ProductsService,
  ) {}

  async listSpecifications(accountId: string, areaId: string) {
    await this.areasService.getArea(accountId, areaId);
    return this.prisma.db.productSpecification.findMany({
      where: { areaId },
      include: { product: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  private async getSpecification(accountId: string, id: string) {
    const spec = await this.prisma.db.productSpecification.findFirst({
      where: { id, area: { project: { accountId } } },
      include: { product: true },
    });
    if (!spec) {
      throw new NotFoundError('Especificação');
    }
    return spec;
  }

  async createSpecification(
    accountId: string,
    areaId: string,
    input: SpecificationInput,
  ) {
    await this.areasService.getArea(accountId, areaId);
    await this.productsService.getProduct(accountId, input.productId); // 404 se o produto não é desta conta
    return this.prisma.db.productSpecification.create({
      data: { areaId, ...input },
      include: { product: true },
    });
  }

  async updateSpecification(
    accountId: string,
    id: string,
    input: SpecificationUpdateInput,
  ) {
    await this.getSpecification(accountId, id);
    return this.prisma.db.productSpecification.update({
      where: { id },
      data: input,
      include: { product: true },
    });
  }

  async deleteSpecification(accountId: string, id: string) {
    await this.getSpecification(accountId, id);
    await this.prisma.db.productSpecification.delete({ where: { id } });
  }
}
