-- Rank Tracking: resolución en segundo plano de las URLs reales del SERP (Google las oculta tras google.com/goto).
CREATE TABLE "SerpResolveTask" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "rankKeywordId" TEXT,
    "keyword" TEXT NOT NULL,
    "locationCode" INTEGER NOT NULL,
    "languageCode" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "depth" INTEGER NOT NULL,
    "taskId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "message" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "SerpResolveTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SerpResolveTask_status_createdAt_idx" ON "SerpResolveTask"("status", "createdAt");
CREATE INDEX "SerpResolveTask_rankKeywordId_idx" ON "SerpResolveTask"("rankKeywordId");
