-- Análisis de URL de la página de cada competidor (Analizador de URL → Competidores).
ALTER TABLE "UrlAnalysis" ADD COLUMN "competitorId" TEXT;

CREATE INDEX "UrlAnalysis_projectId_competitorId_createdAt_idx" ON "UrlAnalysis"("projectId", "competitorId", "createdAt");

ALTER TABLE "UrlAnalysis" ADD CONSTRAINT "UrlAnalysis_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
