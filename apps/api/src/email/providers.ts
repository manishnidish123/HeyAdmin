import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import type { Env } from '@hey-agent/config';
import { GmailEmailProvider } from './gmail-provider';
import type { EmailMessage, EmailProvider } from './provider';

/** Logs instead of sending. Contains links, so only used when explicitly configured. */
export class ConsoleEmailProvider implements EmailProvider {
  constructor(private readonly logger: Logger) {}
  async send(message: EmailMessage): Promise<void> {
    this.logger.info(
      { to: message.to, subject: message.subject, text: message.text },
      'email (console)',
    );
  }
}

export class SmtpEmailProvider implements EmailProvider {
  private readonly transport;
  constructor(
    host: string,
    port: number,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport({ host, port, secure: false });
  }
  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}

export function createEmailProvider(env: Env, logger: Logger): EmailProvider {
  if (env.EMAIL_PROVIDER === 'console') return new ConsoleEmailProvider(logger);
  if (env.EMAIL_PROVIDER === 'gmail')
    return new GmailEmailProvider(
      {
        clientId: env.GMAIL_CLIENT_ID,
        clientSecret: env.GMAIL_CLIENT_SECRET,
        refreshToken: env.GMAIL_REFRESH_TOKEN,
      },
      env.EMAIL_FROM,
    );
  return new SmtpEmailProvider(env.SMTP_HOST, env.SMTP_PORT, env.EMAIL_FROM);
}
