import type { EmailMessage } from './provider';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function build(
  to: string,
  subject: string,
  intro: string,
  cta: string,
  url: string,
  outro: string,
): EmailMessage {
  return {
    to,
    subject,
    text: `${intro}\n\n${cta}: ${url}\n\n${outro}`,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(cta)}</a></p><p>${escapeHtml(outro)}</p>`,
  };
}

export const verifyEmailMessage = (to: string, name: string, url: string) =>
  build(
    to,
    'Verify your Hey! Agent email',
    `Hi ${name}, welcome to Hey! Agent.`,
    'Verify your email',
    url,
    'This link expires in 24 hours. If you did not create an account, you can ignore this email.',
  );

export const resetPasswordMessage = (to: string, name: string, url: string) =>
  build(
    to,
    'Reset your Hey! Agent password',
    `Hi ${name}, we received a request to reset your password.`,
    'Choose a new password',
    url,
    'This link expires in 1 hour. If you did not request this, you can ignore this email.',
  );

/** Sent instead of a verification email when the address is already registered (avoids revealing it on the sign-up form). */
export const accountExistsMessage = (to: string, loginUrl: string) =>
  build(
    to,
    'You already have a Hey! Agent account',
    'Someone tried to register this email address, but it already has an account.',
    'Sign in',
    loginUrl,
    'If this was you, sign in or reset your password. If not, you can ignore this email.',
  );

export const invitationMessage = (to: string, inviter: string, company: string, url: string) =>
  build(
    to,
    `${inviter} invited you to ${company} on Hey! Agent`,
    `${inviter} has invited you to join ${company} on Hey! Agent.`,
    'Accept the invitation',
    url,
    'This invitation expires in 7 days. If you were not expecting it, you can ignore this email.',
  );
