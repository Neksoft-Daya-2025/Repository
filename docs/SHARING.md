# File sharing

Open a file's Share action and choose:

- **Specific teammates:** select active users, permission level, optional expiry and note. Owners and authorized admins can manage access without needing the Users administration module.
- **Anyone with the link:** create a download link that requires no sign-in. Default expiry is seven days, or set a future date and time. Copy the link before closing; tokens are returned once and only hashes are stored. Existing links can be revoked individually.
- **Email anyone:** enter up to 10 email addresses, including people without accounts, and send a download link through configured SMTP. Each recipient receives an individual email with the file name, link, and expiry. The link has the same expiry and revocation controls as other public links. Emails are queued asynchronously; queue acceptance does not guarantee mailbox delivery. Partial failures leave only the failed addresses in the form for retry. If all queue attempts fail, the newly created link is revoked.

External emails use `POST /files/:id/public-links/email` with `emails: string[]` and optional ISO `expiresAt`. The default email template is installed on first use without overwriting existing customization. SMTP must be configured and the antivirus scan must be clean. Full download links necessarily appear in outgoing email and the private delivery queue; only hashes are stored in the public-links table and tokens are excluded from audit logs.

Public links download the current clean version at creation. They stop working after revocation, expiry, version changes, file expiry/deletion, deletion of an ancestor folder, or suspension/deletion of the creating account. Link creation and revocation and anonymous downloads are audited without recording the bearer token. Downloads are attachments, with caching and search indexing disabled.

`SHARING_REQUIRE_CLEAN_SCAN=false` temporarily bypasses scan-status gates when creating public/email links and downloading through them. The Share dialog reads this policy from the API. Expiry, revocation, deletion, version binding, and sharing authorization still apply. Regular authenticated downloads/previews and background scanning keep their existing checks. Set the value back to `true` to restore the sharing scan requirement.

The API uses the existing global request rate limit. Keep HTTPS enabled on a public deployment and exclude public download token paths from proxy access logs. Localhost links are usable only on the same computer; remote sharing requires a reachable API URL.

Apply migrations and regenerate Prisma before restarting the API:

```powershell
npm run prisma:generate -w @filerepo/backend
npm exec --workspace @filerepo/backend -- prisma migrate deploy --config ../../prisma.config.ts
```

Focused checks:

```powershell
node --test scripts/public-sharing.test.cjs
node scripts/public-sharing-smoke.mjs
```

The smoke check creates and permanently deletes its own test file, checks antivirus processing and unauthenticated downloads, and checks teammate sharing when a recipient account exists.

Queue development scripts use `ts-node` so NestJS constructor metadata is emitted. Running these Nest workers through a transpiler that omits this metadata can leave injected scan/email services undefined.
