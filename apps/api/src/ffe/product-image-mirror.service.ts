import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { runWithCronLock } from '../common/cron-lock';
import {
  deleteObjects,
  isStorageConfigured,
  pathFromPublicUrl,
  uploadObject,
} from '../storage/object-storage';
import { fetchImageSafely } from './image-fetch';

// Falha (loja fora, imagem removida, não é imagem) não é tentada de novo
// antes disto -- o cron roda a cada 10 min e não deve martelar a loja.
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
const BATCH = 20;

// Copia a capa do produto (imageUrl, normalmente hotlink da loja vindo
// do Captura) pro storage próprio. Dois gatilhos:
// - logo depois de salvar o produto (ProductsService chama mirrorProduct
//   sem esperar -- quem envia pelo Captura não espera download de imagem);
// - cron a cada 10 min, que pega o que ficou pra trás (reinício da API no
//   meio, storage configurado depois, falha antiga vencida).
@Injectable()
export class ProductImageMirrorService {
  private readonly logger = new Logger(ProductImageMirrorService.name);

  constructor(private readonly prisma: PrismaService) {}

  // Nunca lança: é chamado em segundo plano. O resultado fica gravado no
  // próprio Product (imageStoredUrl ou imageMirrorError).
  async mirrorProduct(productId: string): Promise<void> {
    if (!isStorageConfigured()) return;
    const product = await this.prisma.db.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        accountId: true,
        imageUrl: true,
        imageStoredUrl: true,
        imageStoredFrom: true,
      },
    });
    if (!product?.imageUrl || product.imageStoredFrom === product.imageUrl)
      return;
    const source = product.imageUrl;

    try {
      const image = await fetchImageSafely(source);
      const hash = createHash('sha256')
        .update(image.bytes)
        .digest('hex')
        .slice(0, 20);
      const path = `products/${product.accountId}/${product.id}-${hash}.${image.extension}`;
      const storedUrl = await uploadObject(
        path,
        image.bytes,
        image.contentType,
      );
      // updateMany condicional: se o imageUrl mudou enquanto baixávamos,
      // esta cópia é de uma origem velha e não deve ser gravada.
      const saved = await this.prisma.db.product.updateMany({
        where: { id: product.id, imageUrl: source },
        data: {
          imageStoredUrl: storedUrl,
          imageStoredFrom: source,
          imageMirrorError: null,
          imageMirrorTriedAt: new Date(),
        },
      });
      // A imagem foi trocada: a cópia anterior não é mais referenciada
      // por nada. Só apaga depois que a nova está gravada no produto.
      if (saved.count === 1 && product.imageStoredUrl !== storedUrl) {
        await this.removeStoredImage(product.imageStoredUrl);
      }
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      this.logger.warn(
        `Produto ${product.id}: cópia da imagem falhou -- ${message}`,
      );
      await this.prisma.db.product.updateMany({
        where: { id: product.id, imageUrl: source },
        data: { imageMirrorError: message, imageMirrorTriedAt: new Date() },
      });
    }
  }

  // Apaga do bucket uma cópia que deixou de ser usada (produto apagado ou
  // imagem trocada). Nunca lança: o produto já foi apagado/atualizado no
  // banco, e um arquivo órfão é muito menos grave que falhar a operação.
  // URL que não é do nosso bucket (hotlink da loja) é ignorada.
  async removeStoredImage(storedUrl: string | null): Promise<void> {
    const path = pathFromPublicUrl(storedUrl);
    if (!path) return;
    try {
      await deleteObjects([path]);
    } catch (err) {
      this.logger.warn(
        `Cópia órfã não apagada (${path}): ${(err as Error).message}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async mirrorPending() {
    if (!isStorageConfigured()) return;
    await runWithCronLock(
      this.prisma,
      'product-image-mirror',
      this.logger,
      async () => {
        const retryBefore = new Date(Date.now() - RETRY_AFTER_MS);
        // Comparação entre duas colunas (imageStoredFrom <> imageUrl) --
        // SQL direto em vez de contorcer o filtro do Prisma.
        const pending = await this.prisma.db.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Product"
        WHERE "imageUrl" IS NOT NULL
          AND ("imageStoredFrom" IS NULL OR "imageStoredFrom" <> "imageUrl")
          AND ("imageMirrorTriedAt" IS NULL OR "imageMirrorError" IS NULL OR "imageMirrorTriedAt" < ${retryBefore})
        ORDER BY "createdAt" DESC
        LIMIT ${BATCH}
      `;
        for (const { id } of pending) await this.mirrorProduct(id);
      },
    );
  }
}
