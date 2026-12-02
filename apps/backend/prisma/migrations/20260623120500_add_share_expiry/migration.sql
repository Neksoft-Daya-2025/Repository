ALTER TABLE "access_control_entries" ADD COLUMN "note" TEXT;
ALTER TABLE "access_control_entries" ADD COLUMN "expires_at" TIMESTAMP(3);

CREATE INDEX "access_control_entries_expires_at_idx" ON "access_control_entries"("expires_at");
