INSERT INTO "email_templates" (
  "id",
  "template_key",
  "subject",
  "html_body",
  "text_body",
  "is_enabled",
  "updated_at",
  "created_at"
) VALUES (
  'cmqshareemailtemplate000000001',
  'file.share.created',
  'File shared: {{fileName}}',
  '<p>Hello {{recipientName}},</p><p>{{notificationContext}}</p><p><strong>File:</strong> {{fileName}}<br/><strong>Folder:</strong> {{folderPath}}<br/><strong>Permission:</strong> {{permissionLevel}}<br/><strong>Expires:</strong> {{expiresAt}}<br/><strong>Shared by:</strong> {{actorName}} ({{actorEmail}})<br/><strong>Shared with:</strong> {{sharedWith}}</p><p><strong>Note:</strong> {{note}}</p><p><a href="{{repositoryUrl}}">Open repository</a></p>',
  '{{notificationContext}}

File: {{fileName}}
Folder: {{folderPath}}
Permission: {{permissionLevel}}
Expires: {{expiresAt}}
Shared by: {{actorName}} ({{actorEmail}})
Shared with: {{sharedWith}}
Note: {{note}}

Open repository: {{repositoryUrl}}',
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("template_key") DO UPDATE SET
  "subject" = EXCLUDED."subject",
  "html_body" = EXCLUDED."html_body",
  "text_body" = EXCLUDED."text_body",
  "is_enabled" = true,
  "updated_at" = CURRENT_TIMESTAMP;
