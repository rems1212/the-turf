import nodemailer from 'nodemailer';

let transporter;
let transportFactory = nodemailer.createTransport;
let resendFetch = (...args) => fetch(...args);
const senderDisplayName = 'CLIFT | SPORTS TOURNAMENT PLATFORM';

const getSenderAddress = (sender) => {
  const configuredSender = String(sender || '').trim();
  const match = configuredSender.match(/<([^<>]+)>\s*$/);
  return match ? match[1].trim() : configuredSender;
};

const formatResendSender = (sender) => `${senderDisplayName} <${getSenderAddress(sender)}>`;

const formatSmtpSender = (sender) => ({
  name: senderDisplayName,
  address: getSenderAddress(sender),
});

const smtpConfigurationError = (message) => Object.assign(new Error(message), {
  status: 503,
  publicMessage: message,
  emailFailureCode: 'SMTP_CONFIGURATION',
});

const getEmailTransport = () => {
  const configuredTransport = String(process.env.EMAIL_TRANSPORT || '').trim().toLowerCase();
  if (configuredTransport && !['smtp', 'resend-api'].includes(configuredTransport)) {
    throw smtpConfigurationError('EMAIL_TRANSPORT must be either smtp or resend-api.');
  }
  return configuredTransport
    || (process.env.SMTP_HOST?.trim().toLowerCase() === 'smtp.resend.com' ? 'resend-api' : 'smtp');
};

export const assertEmailConfigured = () => {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = process.env;
  const transport = getEmailTransport();
  const missing = [
    ['SMTP_HOST', SMTP_HOST],
    ...(transport === 'smtp' ? [['SMTP_PORT', SMTP_PORT], ['SMTP_USER', SMTP_USER]] : []),
    ['SMTP_PASSWORD', SMTP_PASSWORD],
    ...(transport === 'resend-api' ? [['SMTP_FROM', SMTP_FROM]] : []),
  ].filter(([, value]) => !String(value || '').trim()).map(([name]) => name);
  if (missing.length) {
    throw smtpConfigurationError(`Email delivery is not configured. Set ${missing.join(', ')} in backend/.env.`);
  }

  if (transport === 'resend-api' && SMTP_HOST.trim().toLowerCase() !== 'smtp.resend.com') {
    throw smtpConfigurationError('The Resend API transport requires SMTP_HOST=smtp.resend.com.');
  }

  if (transport === 'smtp') {
    const port = Number(SMTP_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw smtpConfigurationError('SMTP_PORT must be a valid port number between 1 and 65535.');
    }

    if (process.env.SMTP_SECURE && !['true', 'false'].includes(process.env.SMTP_SECURE.toLowerCase())) {
      throw smtpConfigurationError('SMTP_SECURE must be either true or false.');
    }

    if (SMTP_HOST.trim().toLowerCase() === 'smtp.resend.com') {
      const secure = String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true';
      if (SMTP_USER.trim() !== 'resend') {
        throw smtpConfigurationError('Resend SMTP requires SMTP_USER=resend.');
      }
      if (![465, 587].includes(port)) {
        throw smtpConfigurationError('Resend SMTP requires port 465 or 587.');
      }
      if ((port === 465) !== secure) {
        throw smtpConfigurationError('Use SMTP_SECURE=true on Resend port 465 and false on port 587.');
      }
    }
  }
};

const getTransporter = () => {
  if (transporter) return transporter;
  assertEmailConfigured();
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD } = process.env;
  transporter = transportFactory({
    host: SMTP_HOST.trim(),
    port: Number(SMTP_PORT),
    secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
    requireTLS: Number(SMTP_PORT) === 587,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    auth: { user: SMTP_USER.trim(), pass: SMTP_PASSWORD.trim() },
  });
  return transporter;
};

const sanitizeSmtpDiagnostic = (value, emailText = '') => {
  let sanitized = String(value || '');
  const secretValues = Object.entries(process.env)
    .filter(([name, secret]) => /PASSWORD|API[_-]?KEY|TOKEN|SECRET|CREDENTIAL|PRIVATE[_-]?KEY/i.test(name)
      && String(secret || '').length > 0)
    .map(([, secret]) => String(secret));

  for (const secret of secretValues) {
    sanitized = sanitized.replaceAll(secret, '[REDACTED]');
  }
  for (const content of Array.isArray(emailText) ? emailText : [emailText]) {
    if (content) sanitized = sanitized.replaceAll(content, '[REDACTED_EMAIL_BODY]');
  }

  return sanitized
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .replace(/\b\d{6}\b/g, '[REDACTED_OTP]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[REDACTED_TOKEN]')
    .replace(/(password|api[_-]?key|token|secret|otp)(\s*[:=]\s*)[^\s,;]+/gi, '$1$2[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 500);
};

const describeSmtpFailure = (error) => {
  const code = String(error?.code || '').toUpperCase();
  const responseCode = Number(error?.responseCode);

  if (code === 'EAUTH' || [530, 534, 535].includes(responseCode)) {
    return {
      code: 'SMTP_AUTHENTICATION',
      message: 'The email provider rejected SMTP authentication. Check SMTP_USER and SMTP_PASSWORD in backend/.env.',
    };
  }
  if ((code === 'EENVELOPE' || [550, 553].includes(responseCode))
    && String(error?.command || '').toUpperCase() === 'MAIL FROM') {
    return {
      code: 'SMTP_SENDER_REJECTED',
      message: 'The email provider rejected the sender. Check SMTP_FROM and verify its domain with the provider.',
    };
  }
  if (code === 'EENVELOPE' || [550, 553].includes(responseCode)) {
    return {
      code: 'SMTP_ADDRESS_REJECTED',
      message: 'The email provider rejected an email address. Check the address and the provider account restrictions.',
    };
  }
  if (code === 'ERATELIMIT' || [421, 429].includes(responseCode)) {
    return {
      code: 'SMTP_RATE_LIMITED',
      message: 'The email provider is temporarily rate limiting messages. Wait before trying again.',
    };
  }
  if (/^(ECONNECTION|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|ESOCKET|ETIMEDOUT)$/.test(code)) {
    return {
      code: 'SMTP_CONNECTION',
      message: 'Could not connect to the email provider. Check SMTP_HOST, SMTP_PORT, SMTP_SECURE, and network access.',
    };
  }
  return {
    code: 'SMTP_PROVIDER',
    message: 'The email provider could not send the message. Check the provider configuration and service status.',
  };
};

const makeResendApiFailure = ({ code, message, providerCode, providerMessage, responseCode }, text) => (
  Object.assign(new Error(message), {
    status: 503,
    publicMessage: message,
    emailFailureCode: code,
    providerCode: /^[A-Z0-9_]{1,80}$/.test(String(providerCode || '').toUpperCase())
      ? String(providerCode).toUpperCase()
      : undefined,
    providerCommand: 'HTTPS POST /emails',
    providerMessage: sanitizeSmtpDiagnostic(providerMessage, text),
    responseCode: Number.isInteger(Number(responseCode)) ? Number(responseCode) : undefined,
  })
);

const sendWithResendApi = async ({ to, subject, text, html, attachments = [] }) => {
  const from = formatResendSender(process.env.SMTP_FROM.trim());
  const resendAttachments = attachments.map((attachment) => ({
    content: Buffer.from(attachment.content).toString('base64'),
    filename: attachment.filename,
    ...(attachment.contentType ? { content_type: attachment.contentType } : {}),
    ...(attachment.cid ? { content_id: attachment.cid } : {}),
  }));
  const contentToRedact = [text, html].filter(Boolean);
  let response;
  try {
    response = await resendFetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.SMTP_PASSWORD.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to,
        subject,
        text,
        ...(html ? { html } : {}),
        ...(resendAttachments.length ? { attachments: resendAttachments } : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const providerCode = error?.cause?.code || error?.code;
    throw makeResendApiFailure({
      code: 'RESEND_CONNECTION',
      message: 'Could not connect to the Resend email API over HTTPS. Check outbound network access.',
      providerCode,
      providerMessage: error?.message,
    }, contentToRedact);
  }

  let responseText;
  try {
    responseText = await response.text();
  } catch (error) {
    throw makeResendApiFailure({
      code: 'RESEND_PROVIDER',
      message: 'Could not read the Resend email API response.',
      providerCode: error?.code,
      providerMessage: error?.message,
      responseCode: response.status,
    }, contentToRedact);
  }

  let result;
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }

  if (!response.ok) {
    const providerErrorText = `${result?.name || ''} ${result?.message || result?.error || ''}`.toLowerCase();
    const invalidApiKey = /api[ _-]?key/.test(providerErrorText)
      && /(invalid|missing|required|not found)/.test(providerErrorText);
    const failure = response.status === 401 || response.status === 403 || invalidApiKey
      ? {
        code: 'RESEND_AUTHENTICATION',
        message: 'Resend rejected the API key. Check SMTP_PASSWORD in backend/.env.',
      }
      : response.status === 422
        ? {
          code: 'RESEND_REJECTED',
          message: 'Resend rejected the sender or recipient. Verify SMTP_FROM and the sender domain in Resend.',
        }
        : response.status === 429
          ? {
            code: 'RESEND_RATE_LIMITED',
            message: 'Resend is temporarily rate limiting email delivery. Wait before trying again.',
          }
          : {
            code: 'RESEND_PROVIDER',
            message: 'Resend could not accept the email. Check the provider configuration and service status.',
          };
    throw makeResendApiFailure({
      ...failure,
      providerCode: result?.name || result?.code,
      providerMessage: result?.message || result?.error || responseText,
      responseCode: response.status,
    }, contentToRedact);
  }

  if (typeof result?.id !== 'string' || !result.id.trim()) {
    throw makeResendApiFailure({
      code: 'RESEND_PROVIDER',
      message: 'Resend returned a successful status without confirming the email message.',
      providerMessage: responseText,
      responseCode: response.status,
    }, contentToRedact);
  }
};

export const sendAuthEmail = async ({ to, subject, text, html, attachments = [] }) => {
  const contentToRedact = [text, html].filter(Boolean);
  try {
    if (getEmailTransport() === 'resend-api') {
      assertEmailConfigured();
      await sendWithResendApi({ to, subject, text, html, attachments });
      return;
    }

    const mailer = getTransporter();
    const result = await mailer.sendMail({
      from: formatSmtpSender(process.env.SMTP_FROM?.trim() || process.env.SMTP_USER.trim()),
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      ...(attachments.length ? { attachments } : {}),
    });
    if (Array.isArray(result?.rejected) && result.rejected.length > 0) {
      const rejection = Object.assign(new Error('SMTP recipient was rejected.'), {
        code: 'EENVELOPE',
        command: 'RCPT TO',
        responseCode: 550,
      });
      throw rejection;
    }
    if (!Array.isArray(result?.accepted) || result.accepted.length === 0) {
      throw Object.assign(new Error('SMTP did not confirm acceptance of the message.'), { code: 'ENODATA' });
    }
  } catch (error) {
    if (error?.emailFailureCode) throw error;
    const failure = describeSmtpFailure(error);
    throw Object.assign(new Error(failure.message), {
      status: 503,
      publicMessage: failure.message,
      emailFailureCode: failure.code,
      providerCode: /^[A-Z0-9_]+$/.test(String(error?.code || '').toUpperCase())
        ? String(error.code).toUpperCase()
        : undefined,
      providerCommand: sanitizeSmtpDiagnostic(error?.command, contentToRedact),
      providerMessage: sanitizeSmtpDiagnostic(error?.message, contentToRedact),
      responseCode: Number.isInteger(Number(error?.responseCode))
        ? Number(error.responseCode)
        : undefined,
    });
  }
};

export const setEmailTransportFactory = (factory) => {
  transportFactory = factory || nodemailer.createTransport;
  transporter = undefined;
};

export const setResendFetch = (fetchImplementation) => {
  resendFetch = fetchImplementation || ((...args) => fetch(...args));
};
