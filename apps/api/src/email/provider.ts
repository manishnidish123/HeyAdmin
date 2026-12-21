export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Transport-agnostic email sending. SMTP (Mailpit) in development; a Gmail API provider is
 * added behind this same interface later. Business code never imports a concrete provider.
 */
export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}
