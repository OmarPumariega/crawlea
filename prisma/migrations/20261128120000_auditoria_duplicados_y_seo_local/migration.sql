-- AlterTable
ALTER TABLE "AuditPage" ADD COLUMN     "contentHash" TEXT,
ADD COLUMN     "nearDuplicateOf" TEXT,
ADD COLUMN     "nearDuplicateSimilarity" INTEGER,
ADD COLUMN     "localSignals" JSONB;
