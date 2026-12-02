CREATE TABLE "public_file_links" (
  "id" TEXT NOT NULL,
  "file_id" TEXT NOT NULL,
  "version_id" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  CONSTRAINT "public_file_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "public_file_links_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "public_file_links_token_hash_key" ON "public_file_links"("token_hash");
CREATE INDEX "public_file_links_file_id_idx" ON "public_file_links"("file_id");
