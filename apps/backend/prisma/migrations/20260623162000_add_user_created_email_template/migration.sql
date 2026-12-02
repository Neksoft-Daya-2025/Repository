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
  'cmqusercreatedemailtpl000001',
  'user.created',
  'Your Enterprise File Repository account is ready',
  '<p>Hello {{recipientName}},</p><p>Your Enterprise File Repository account has been created.</p><p><strong>Login URL:</strong> <a href="{{loginUrl}}">{{loginUrl}}</a><br/><strong>Email:</strong> {{email}}<br/><strong>Temporary password:</strong> {{temporaryPassword}}<br/><strong>Department:</strong> {{departmentName}}<br/><strong>Roles:</strong> {{roleNames}}<br/><strong>Created by:</strong> {{createdBy}}</p><p>Please sign in and change your temporary password after first login.</p>',
  'Hello {{recipientName}},

Your Enterprise File Repository account has been created.

Login URL: {{loginUrl}}
Email: {{email}}
Temporary password: {{temporaryPassword}}
Department: {{departmentName}}
Roles: {{roleNames}}
Created by: {{createdBy}}

Please sign in and change your temporary password after first login.',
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
