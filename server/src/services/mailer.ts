import nodemailer, { type Transporter } from 'nodemailer';
import { env, isProd } from '../config/env';
import { logger } from '../lib/logger';

let transporter: Transporter | null = null;

export const mailConfigured = () => Boolean(env.SMTP_URL);

/**
 * Sends a transactional email. Without SMTP configured, development builds log the
 * message (so links can be copied) and production builds report that mail is unavailable.
 */
export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  if (!env.SMTP_URL) {
    if (!isProd) logger.info({ to, subject, text }, '[dev mailer] email not sent (SMTP_URL not set)');
    else logger.warn({ subject }, 'SMTP not configured; email not sent');
    return false;
  }
  transporter ??= nodemailer.createTransport(env.SMTP_URL);
  try {
    await transporter.sendMail({ from: env.MAIL_FROM, to, subject, text });
    return true;
  } catch (err) {
    logger.error({ err, subject }, 'Failed to send email');
    return false;
  }
}
