-- Existing access-control entries are grants. DENY is additive and user-specific.
CREATE TYPE "AccessControlEffect" AS ENUM ('ALLOW', 'DENY');

ALTER TABLE "access_control_entries"
ADD COLUMN "effect" "AccessControlEffect" NOT NULL DEFAULT 'ALLOW';

CREATE INDEX "access_control_entries_effect_idx"
ON "access_control_entries"("effect");
