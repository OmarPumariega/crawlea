-- Rank Tracking: cada chequeo guarda el SERP orgánico completo (quién sale y en qué posición), no solo la posición propia.
ALTER TABLE "RankPosition" ADD COLUMN "results" JSONB;
