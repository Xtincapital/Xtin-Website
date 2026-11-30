import nodemailer from 'nodemailer';

// Email: Resend or Brevo over HTTPS when configured, otherwise SMTP (Gmail).
const useSmtp = process.env.EMAIL_USER && process.env.EMAIL_PASS;
if (!useSmtp && !process.env.RESEND_API_KEY && !process.env.BREVO_API_KEY) {
  console.warn('Warning: no email service configured. Set RESEND_API_KEY, BREVO_API_KEY, or EMAIL_USER + EMAIL_PASS.');
}

// Create SMTP transporter if credentials are available
let smtpTransporter: ReturnType<typeof nodemailer.createTransport> | null = null;
if (useSmtp) {
  smtpTransporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.EMAIL_PORT ?? '') || 587,
    secure: process.env.EMAIL_SECURE === 'true' || false,    connectionTimeout: 60000, // 60 seconds connection timeout
    greetingTimeout: 30000,   // 30 seconds greeting timeout
    socketTimeout: 60000,     // 60 seconds socket timeout
    pool: true,               // Enable connection pooling
    maxConnections: 5,        // Maximum connections to keep alive
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });
}

const htmlToText = (html = '') =>
  String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();

const buildUnsubscribeHeaders = (to: string) => {
  const supportEmail = process.env.EMAIL_REPLY_TO || process.env.EMAIL_USER || 'support@xtincapital.com';
  const backendUrl = process.env.BACKEND_URL || '';
  const unsubscribeMailto = `<mailto:${supportEmail}?subject=Unsubscribe%20${encodeURIComponent(to)}>`;
  const unsubscribeUrl = backendUrl
    ? `<${backendUrl}/api/subscribers/unsubscribe?email=${encodeURIComponent(to)}>`
    : null;

  return {
    'List-Unsubscribe': unsubscribeUrl ? `${unsubscribeMailto}, ${unsubscribeUrl}` : unsubscribeMailto,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'Precedence': 'bulk',
    'X-Auto-Response-Suppress': 'OOF, AutoReply',
  };
};

/**
 * Which service sends mail. HTTPS APIs come first: many hosts (Render's free
 * plan included) block outgoing SMTP ports, which makes every Gmail send fail
 * on the server even though it works locally.
 *   RESEND_API_KEY → Resend (https://resend.com; needs a verified domain)
 *   BREVO_API_KEY  → Brevo  (https://brevo.com; a verified sender address)
 *   EMAIL_USER + EMAIL_PASS → SMTP (Gmail by default)
 */
export const emailProvider = () =>
  process.env.RESEND_API_KEY ? 'resend' : process.env.BREVO_API_KEY ? 'brevo' : useSmtp && smtpTransporter ? 'smtp' : null;

const postJson = async (url: string, headers: any, body: any) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`${new URL(url).host} ${res.status}: ${detail}`);
  }
  return res.json().catch(() => ({}));
};

/**
 * Send one email through the configured provider. Throws on failure.
 */
export const sendEmail = async (to: string, subject: string, html: string) => {
  const text = htmlToText(html);
  const fromAddress = process.env.EMAIL_FROM || process.env.EMAIL_USER || 'noreply@xtincapital.com';
  const fromName = process.env.EMAIL_FROM_NAME || 'Xtin Capital';
  const replyTo = process.env.EMAIL_REPLY_TO || process.env.EMAIL_USER || fromAddress;
  const headers = buildUnsubscribeHeaders(to);
  const provider = emailProvider();

  try {
    if (provider === 'resend') {
      const r = await postJson('https://api.resend.com/emails', { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, {
        from: `${fromName} <${fromAddress}>`, to: [to], reply_to: replyTo, subject, html, text, headers,
      });
      console.log(`Email sent via Resend: ${to} (${r.id ?? 'ok'})`);
      return { success: true, service: 'resend' };
    }
    if (provider === 'brevo') {
      const r = await postJson('https://api.brevo.com/v3/smtp/email', { 'api-key': process.env.BREVO_API_KEY, accept: 'application/json' }, {
        sender: { name: fromName, email: fromAddress }, to: [{ email: to }], replyTo: { email: replyTo },
        subject, htmlContent: html, textContent: text, headers,
      });
      console.log(`Email sent via Brevo: ${to} (${r.messageId ?? 'ok'})`);
      return { success: true, service: 'brevo' };
    }
    if (provider === 'smtp' && smtpTransporter) {
      const info = await smtpTransporter.sendMail({ from: `${fromName} <${fromAddress}>`, to, replyTo, subject, html, text, headers });
      console.log(`Email sent via SMTP: ${to} (${info.messageId})`);
      return { success: true, service: 'smtp' };
    }
    throw new Error('No email service configured (set RESEND_API_KEY, BREVO_API_KEY, or EMAIL_USER + EMAIL_PASS)');
  } catch (error: any) {
    console.error(`Error sending email to ${to} via ${provider ?? 'none'}:`, error.message);
    throw error;
  }
};

/**
 * Send email to multiple recipients with rate limiting
 */
export const sendEmailToAll = async (emails: any, subject: string, html: string) => {
  console.log(`[Email Service] Starting to send ${emails.length} emails...`);
  let successCount = 0;
  let failCount = 0;
  let firstError = null;
  
  // Send emails sequentially with delay to avoid rate limiting
  for (const email of emails) {
    try {
      await sendEmail(email, subject, html);
      successCount++;
      console.log(`✓ Successfully sent to ${email}`);
      
      // Add delay between emails (1 second)
      if (emails.indexOf(email) < emails.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    } catch (error: any) {
      failCount++;
      if (!firstError) firstError = error.message;
      console.error(`✗ Failed to send to ${email}:`, error.message);
    }
  }
  
  console.log(`[Email Service] Completed: ${successCount} success, ${failCount} failed`);
  return { successCount, failCount, firstError, provider: emailProvider() };
};