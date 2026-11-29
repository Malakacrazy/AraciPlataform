-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "imageMirrorError" TEXT,
ADD COLUMN     "imageMirrorTriedAt" TIMESTAMP(3),
ADD COLUMN     "imageStoredFrom" TEXT,
ADD COLUMN     "imageStoredUrl" TEXT;
