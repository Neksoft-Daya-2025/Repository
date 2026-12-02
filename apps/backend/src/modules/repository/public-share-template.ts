export const publicShareEmailTemplate = {
  templateKey: "file.public-link.created",
  subject: "File shared with you: {{fileName}}",
  textBody: "{{senderName}} shared a file with you.\n\nFile: {{fileName}}\nDownload: {{downloadUrl}}\nLink expires: {{expiresAt}}\n\nNo account or sign-in is required. Anyone holding this link can download the file until it expires or is revoked.",
  htmlBody: "<p>{{senderName}} shared a file with you.</p><p><strong>File:</strong> {{fileName}}<br/><strong>Link expires:</strong> {{expiresAt}}</p><p><a href=\"{{downloadUrl}}\">Download file</a></p><p>No account or sign-in is required. Anyone holding this link can download the file until it expires or is revoked.</p>"
};
