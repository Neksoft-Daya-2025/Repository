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
  'cmqpasswordresetemailtpl001',
  'password.reset',
  'Reset your Enterprise File Repository password',
  '<p>Hello {{recipientName}},</p><p>A password reset was requested for your Enterprise File Repository account.</p><p><a href="{{resetUrl}}">Reset password</a></p><p>This link expires at {{expiresAt}}.</p><p>If you did not request this, you can ignore this email.</p>',
  'Hello {{recipientName}},

A password reset was requested for your Enterprise File Repository account.

Reset link: {{resetUrl}}
This link expires at {{expiresAt}}.

If you did not request this, you can ignore this email.',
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
