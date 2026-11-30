import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { ApiError, NotFoundError } from '../common/api-error';
import { normalizeSourceUrl } from './source-url';
import { ProductImageMirrorService } from './product-image-mirror.service';

export const productInputSchema = z.object({
  name: z.string().min(1),
  supplier: z.string().optional(),
  price: z.number().nonnegative().optional(),
  dimensions: z.string().optional(),
  finish: z.string().optional(),
  leadTimeDays: z.number().int().nonnegative().optional(),
  imageUrl: z.url().optional(),
  sourceUrl: z.url().optional(), // preenchido quando capturado via Captura/web scraper
  isGeneric: z.boolean().optional(), // placeholder quando o SKU ainda não foi escolhido
  category: z.string().optional(),
  sku: z.string().trim().min(1).max(120).optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  variantOfId: z.string().min(1).optional(),
  variantLabel: z.string().min(1).optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;

const productListInclude = {
  images: { orderBy: { order: 'asc' as const } },
  variantOf: { select: { id: true, name: true } },
  variants: { select: { id: true, name: true, variantLabel: true, price: true } },
};

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly imageMirror: ProductImageMirrorService,
  ) {}

  // Cópia da imagem em segundo plano -- quem envia pelo Captura não
  // espera o download. mirrorProduct nunca lança (grava o erro no
  // Product), o catch é só cinto de segurança.
  private mirrorInBackground(productId: string) {
    void this.imageMirror.mirrorProduct(productId).catch(() => undefined);
  }

  listProducts(accountId: string) {
    return this.prisma.db.product.findMany({
      where: { accountId },
      include: productListInclude,
      orderBy: { name: 'asc' },
    });
  }

  async getProduct(accountId: string, id: string) {
    const product = await this.prisma.db.product.findFirst({
      where: { id, accountId },
      include: {
        ...productListInclude,
        priceHistory: { orderBy: { recordedAt: 'desc' as const }, take: 20 },
      },
    });
    if (!product) {
      throw new NotFoundError('Produto');
    }
    return product;
  }

  // Só um nível de variante: o produto apontado por variantOfId não pode
  // ele mesmo ser uma variante (senão vira árvore), e o produto sendo
  // salvo não pode já ser pai de outras variantes (senão viraria variante
  // e pai ao mesmo tempo). FK sozinha não expressa nenhuma das duas.
  private async validateVariantOf(
    accountId: string,
    currentId: string | null,
    variantOfId: string,
  ) {
    if (variantOfId === currentId) {
      throw new ApiError('INVALID_VARIANT', 'Um produto não pode ser variante de si mesmo.', 422);
    }
    const target = await this.prisma.db.product.findFirst({
      where: { id: variantOfId, accountId },
      select: { id: true, variantOfId: true },
    });
    if (!target) {
      throw new NotFoundError('Produto pai (variantOfId)');
    }
    if (target.variantOfId !== null) {
      throw new ApiError(
        'INVALID_VARIANT',
        'Esse produto já é uma variante de outro — não pode ter sub-variante.',
        422,
      );
    }
    if (currentId) {
      const childCount = await this.prisma.db.product.count({ where: { variantOfId: currentId } });
      if (childCount > 0) {
        throw new ApiError(
          'INVALID_VARIANT',
          'Este produto já é pai de outras variantes — não pode virar variante de outro produto.',
          422,
        );
      }
    }
  }

  // O Captura reenvia o mesmo item toda vez que o orçamento é mandado de
  // novo (o usuário reabre a Biblioteca, clica "Enviar" outra vez) --
  // sem upsert, cada reenvio duplicava o Product no catálogo. sourceUrl é
  // o único identificador estável de origem que a extensão manda; sem
  // ele (cadastro manual pela própria plataforma) sempre cria novo,
  // porque não há como saber se é "o mesmo" produto.
  //
  // Onda 1 (29 nov 2026): a URL é normalizada (ver source-url.ts) e o
  // find-then-write roda numa transação com advisory lock pela URL --
  // mesmo padrão de invoices.service.ts. Sem o lock, dois envios
  // simultâneos do mesmo item (dois cliques em "Enviar") passavam os dois
  // pelo findFirst e criavam dois Products. Não é @@unique porque um
  // catálogo de produção pode já ter duplicatas, e a migration falharia.
  async createProduct(accountId: string, input: ProductInput) {
    const product = await this.upsertProduct(accountId, input);
    this.mirrorInBackground(product.id);
    return product;
  }

  private async upsertProduct(accountId: string, input: ProductInput) {
    if (input.variantOfId) {
      if (!input.variantLabel) {
        throw new ApiError(
          'INVALID_VARIANT',
          'variantLabel é obrigatório junto de variantOfId — sem rótulo, a variante fica indistinguível do produto pai na tela.',
          422,
        );
      }
      await this.validateVariantOf(accountId, null, input.variantOfId);
    }
    if (!input.sourceUrl) {
      return this.prisma.db.$transaction(async (tx) => {
        const created = await tx.product.create({ data: { ...input, accountId }, include: productListInclude });
        await recordPriceIfChanged(tx, created.id, null, input.price, 'manual');
        return created;
      });
    }

    const rawUrl = input.sourceUrl;
    const sourceUrl = normalizeSourceUrl(rawUrl);
    const data = { ...input, sourceUrl };
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`product-source:${accountId}:${sourceUrl}`}))`;
      // A URL crua também casa: produtos gravados antes da normalização
      // ficaram com o href original, e devem ser atualizados, não
      // duplicados, no primeiro reenvio depois desta mudança.
      const existing = await tx.product.findFirst({
        where: { accountId, sourceUrl: { in: [...new Set([sourceUrl, rawUrl])] } },
        orderBy: { createdAt: 'asc' },
      });
      if (existing) {
        const updated = await tx.product.update({
          where: { id: existing.id },
          data: { ...data, ...resetMirrorIfImageChanged(existing.imageUrl, input.imageUrl) },
          include: productListInclude,
        });
        await recordPriceIfChanged(tx, existing.id, existing.price, input.price, 'captura');
        return updated;
      }
      const created = await tx.product.create({ data: { ...data, accountId }, include: productListInclude });
      await recordPriceIfChanged(tx, created.id, null, input.price, 'captura');
      return created;
    });
  }

  async updateProduct(
    accountId: string,
    id: string,
    input: Partial<ProductInput>,
  ) {
    const current = await this.getProduct(accountId, id);
    if (input.variantOfId) {
      await this.validateVariantOf(accountId, id, input.variantOfId);
    }
    const data = {
      ...(input.sourceUrl ? { ...input, sourceUrl: normalizeSourceUrl(input.sourceUrl) } : input),
      ...resetMirrorIfImageChanged(current.imageUrl, input.imageUrl),
    };
    const updated = await this.prisma.db.$transaction(async (tx) => {
      const result = await tx.product.update({ where: { id }, data, include: productListInclude });
      await recordPriceIfChanged(tx, id, current.price, input.price, 'manual');
      return result;
    });
    this.mirrorInBackground(id);
    return updated;
  }

  async deleteProduct(accountId: string, id: string) {
    const product = await this.getProduct(accountId, id);
    await this.prisma.db.product.delete({ where: { id } });
    // Depois do delete no banco: se o delete falhar (produto ainda
    // especificado em algum ambiente), a imagem continua em uso.
    await this.imageMirror.removeStoredImage(product.imageStoredUrl);
  }

  async addImage(accountId: string, productId: string, url: string) {
    await this.getProduct(accountId, productId);
    const count = await this.prisma.db.productImage.count({ where: { productId } });
    return this.prisma.db.productImage.create({
      data: { productId, url, order: count },
    });
  }

  async removeImage(accountId: string, id: string) {
    const image = await this.prisma.db.productImage.findFirst({
      where: { id, product: { accountId } },
    });
    if (!image) {
      throw new NotFoundError('Imagem do produto');
    }
    await this.prisma.db.productImage.delete({ where: { id } });
  }
}

// Origem da imagem trocou: o erro/tentativa da origem antiga não pode
// segurar a nova por 24h (ver RETRY_AFTER_MS no mirror). A cópia antiga
// (imageStoredUrl) fica, mas a tela só a usa quando imageStoredFrom ===
// imageUrl, então ela some da tela até a nova cópia ficar pronta.
function resetMirrorIfImageChanged(previous: string | null, next: string | undefined) {
  return next !== undefined && next !== previous ? { imageMirrorError: null, imageMirrorTriedAt: null } : {};
}

type PriceTx = Pick<PrismaService['db'], 'productPriceHistory'>;

// Uma linha por MUDANÇA de preço, não por envio -- reenviar o orçamento
// com o mesmo preço não deve encher o histórico. Preço ausente no input
// ("não informado") não é mudança.
async function recordPriceIfChanged(
  tx: PriceTx,
  productId: string,
  previous: unknown,
  next: number | undefined,
  source: 'captura' | 'manual',
) {
  if (next === undefined) return;
  if (previous !== null && previous !== undefined && Number(previous) === next) return;
  await tx.productPriceHistory.create({ data: { productId, price: next, source } });
}
