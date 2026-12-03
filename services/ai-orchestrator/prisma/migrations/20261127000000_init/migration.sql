-- CreateEnum
CREATE TYPE "AiRequestStatus" AS ENUM ('RESPONDIDO', 'A_CLARIFICAR', 'RECUSADO', 'A_AGUARDAR_CONFIRMACAO', 'A_APLICAR', 'APLICADO', 'CANCELADO', 'EXPIRADO', 'FALHADO');

-- CreateEnum
CREATE TYPE "PolicyDecision" AS ENUM ('PERMITIDO', 'RECUSADO');

-- CreateTable
CREATE TABLE "ai_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "user_email" VARCHAR(254) NOT NULL,
    "text" VARCHAR(500) NOT NULL,
    "status" "AiRequestStatus" NOT NULL,
    "intent" JSONB,
    "decision" "PolicyDecision",
    "rule" VARCHAR(40),
    "plan" JSONB,
    "reply" TEXT NOT NULL,
    "error" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_requests_created_at_idx" ON "ai_requests"("created_at");
