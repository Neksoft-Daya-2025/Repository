# Trademark files

The **Trademark** sidebar item appears immediately after **Recycle Bin**, at `/?module=trademark`.

Select one or more files and an expiry date to upload. Each file uses the existing storage, antivirus scanning, file permissions, and sharing controls. Document formats are unrestricted in the picker; the repository's executable-file blocklist and upload size limit still apply. Each upload batch uses one expiry date. Successful files are removed from the retry queue if a later file fails.

The list supports search, pagination, refresh, download, sharing, and expiry editing. Expiry labels distinguish active files, files due within 30 days, and expired files. Calendar dates display consistently with the date selected during upload. Tracking an expiry does not automatically delete the document or send a renewal reminder.

An administrator's first upload creates the dedicated Trademark repository folder. Subsequent access follows existing folder/file permissions. No schema migration is required specifically for this feature.

API: `GET /trademarks`, `POST /trademarks/upload`, and `PATCH /trademarks/:id/expiry`, under the `/api/v1` prefix. Expiry dates are required, validated as real calendar dates, and use the repository's current-or-future-date policy. Changes are audited. Generic repository uploads into the Trademark folder must also supply an expiry date.

Focused check: `node --test scripts/trademarks.test.cjs`.
