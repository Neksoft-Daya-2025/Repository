ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'FOLDER_LOCKED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'FOLDER_UNLOCKED';

ALTER TABLE "folders"
  ADD COLUMN "locked_at" TIMESTAMP(3),
  ADD COLUMN "locked_by" TEXT,
  ADD COLUMN "lock_reason" TEXT;

CREATE INDEX "folders_locked_at_idx" ON "folders"("locked_at");
