import nodemailer from 'nodemailer';
import { ApiError } from '../common/errors/ApiError.js';

let transport;

export function mailConfigured() {
  const env = process.env;
  const port = Number(env.SMTP_PORT);
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM &&
    Number.isInteger(port) && port > 0 && port <= 65535 && ['true', 'false'].includes(env.SMTP_SECURE));
}

export function mailTransport() {
  if (!mailConfigured()) throw ApiError.serviceUnavailable('Email delivery is not configured.');
  const secure = process.env.SMTP_SECURE === 'true';
  transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure,
    requireTLS: !secure,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return transport;
}

export async function sendEmail(to, {subject, text, html, attachments}) {
  const client = mailTransport();
  try {
    const result = await client.sendMail({ from: process.env.SMTP_FROM, to, subject, text, html, attachments });
    if (!result.accepted?.length) throw Error('Recipient rejected');
  } catch (error) {
    console.error('[smtp] Delivery failed', error.code || 'REJECTED', error.responseCode);
    throw ApiError.serviceUnavailable('Could not send email. Please try again later.');
  }
}
