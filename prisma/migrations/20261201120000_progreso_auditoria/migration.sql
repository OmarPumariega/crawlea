-- Progreso en vivo de la auditoría (fase, páginas hechas y total estimado).
ALTER TABLE "AuditRun" ADD COLUMN "progressPhase" TEXT;
ALTER TABLE "AuditRun" ADD COLUMN "progressDone" INTEGER;
ALTER TABLE "AuditRun" ADD COLUMN "progressTotal" INTEGER;
