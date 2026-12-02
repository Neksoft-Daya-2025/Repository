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
  'cmqloginsuccessemailtpl001',
  'login.success',
  'New login to Enterprise File Repository',
  '<p>Hello {{recipientName}},</p><p>Your Enterprise File Repository account was just used to sign in.</p><p><strong>Email:</strong> {{email}}<br/><strong>Login time:</strong> {{loginAt}}<br/><strong>Roles:</strong> {{roleNames}}<br/><strong>Method:</strong> {{loginMethod}}</p><p><a href="{{appUrl}}">Open app</a></p><p>If this was not you, contact your administrator immediately.</p>',
  'Hello {{recipientName}},

Your Enterprise File Repository account was just used to sign in.

Email: {{email}}
Login time: {{loginAt}}
Roles: {{roleNames}}
Method: {{loginMethod}}

Open app: {{appUrl}}

If this was not you, contact your administrator immediately.',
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
