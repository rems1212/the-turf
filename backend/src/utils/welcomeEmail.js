import { readFileSync } from 'node:fs';

const logoContent = readFileSync(new URL('../assets/clift-logo.png', import.meta.url));
const logoAttachment = {
  filename: 'clift-logo.png',
  content: logoContent,
  contentType: 'image/png',
  contentDisposition: 'inline',
  cid: 'clift-logo',
};

const roleWelcomeCopy = {
  player: {
    label: 'Player',
    welcome: 'Welcome to the CLIFT sports community. Discover tournaments and get ready to take part in competitions.',
    nextStep: 'Explore available tournaments and keep your player profile up to date.',
  },
  'turf-owner': {
    label: 'Turf Owner',
    welcome: 'Bring your sports facility into the CLIFT community and help local players find a place to play.',
    nextStep: 'Manage your venue listing and keep its details up to date.',
  },
  coach: {
    label: 'Coach',
    welcome: 'Join the CLIFT sports community and support athletes and teams.',
    nextStep: 'Keep your coaching profile up to date as you support athletes and teams.',
  },
  scorer: {
    label: 'Scorer',
    welcome: 'Your verified Scorer account is ready to support sporting events on CLIFT.',
    nextStep: 'Keep your scorer profile up to date and support sporting events.',
  },
};

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

export const createWelcomeEmail = (user) => {
  const roleCopy = roleWelcomeCopy[user?.role];
  if (!roleCopy) return null;

  const firstName = String(user.fullName || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')[0] || 'there';
  const safeFirstName = escapeHtml(firstName);
  const text = [
    'CLIFT | SPORTS TOURNAMENT PLATFORM',
    'RISE. PLAY. CONQUER.',
    '',
    'WELCOME TO CLIFT!',
    'Your sports community starts here.',
    '',
    `Hi ${firstName},`,
    '',
    'ACCOUNT STATUS: EMAIL VERIFIED',
    `Your email address has been verified for your ${roleCopy.label} account.`,
    '',
    roleCopy.welcome,
    '',
    "WHAT'S NEXT",
    roleCopy.nextStep,
    '',
    'EXPLORE CLIFT',
    'Sign in to your CLIFT account when you are ready to get started.',
    '',
    'Wishing you great games and good times,',
    'The CLIFT Team',
    '',
    'You received this message because your email address was verified on CLIFT. If you did not create this account, you can ignore this email.',
  ].join('\n');
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="x-apple-disable-message-reformatting" />
  </head>
  <body style="margin:0;padding:16px;background:#071426;font-family:Arial,Helvetica,sans-serif;color:#14233b;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;border-collapse:separate;border-spacing:0;background:#ffffff;border:1px solid #20324d;border-radius:12px;overflow:hidden;">
      <tr>
        <td align="center" bgcolor="#0b1930" style="padding:28px 20px 26px;background:#0b1930;text-align:center;">
          <img src="cid:clift-logo" alt="CLIFT logo - Rise. Play. Conquer." width="172" height="96" style="display:block;width:172px;max-width:100%;height:auto;margin:0 auto 18px;border:0;color:#ffffff;font-size:14px;" />
          <p style="margin:0;color:#ffffff;font-size:12px;font-weight:700;line-height:1.5;letter-spacing:1.5px;">CLIFT | SPORTS TOURNAMENT PLATFORM</p>
          <p style="margin:9px 0 0;color:#62a8ff;font-size:12px;font-weight:700;line-height:1.5;letter-spacing:2px;">RISE. PLAY. CONQUER.</p>
        </td>
      </tr>
      <tr>
        <td style="padding:30px 32px 28px;">
          <p style="margin:0 0 9px;color:#2872d7;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:1.7px;">YOUR NEXT CHAPTER STARTS HERE</p>
          <h1 style="margin:0;color:#10213b;font-size:28px;line-height:1.2;">WELCOME TO CLIFT!</h1>
          <p style="margin:10px 0 24px;color:#52637a;font-size:16px;line-height:1.6;">Your sports community starts here.</p>
          <p style="margin:0 0 14px;color:#192a43;font-size:16px;line-height:1.6;">Hi ${safeFirstName},</p>
          <p style="margin:0 0 20px;color:#465870;font-size:15px;line-height:1.7;">${roleCopy.welcome}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 22px;background:#f0f6ff;border:1px solid #d8e7fb;">
            <tr>
              <td style="padding:16px 18px;border-left:4px solid #2872d7;">
                <p style="margin:0 0 6px;color:#2872d7;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:1.5px;">ACCOUNT STATUS</p>
                <p style="margin:0 0 5px;color:#10213b;font-size:15px;font-weight:700;line-height:1.5;">EMAIL VERIFIED</p>
                <p style="margin:0;color:#465870;font-size:14px;line-height:1.6;">Your email address has been verified for your ${roleCopy.label} account.</p>
              </td>
            </tr>
          </table>
          <p style="margin:0 0 9px;color:#2872d7;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:1.7px;">WHAT'S NEXT</p>
          <p style="margin:0 0 13px;color:#192a43;font-size:15px;font-weight:700;line-height:1.6;">${roleCopy.nextStep}</p>
          <p style="margin:0 0 22px;color:#52637a;font-size:14px;line-height:1.6;">Sign in to your CLIFT account when you are ready to get started.</p>
          <p style="margin:0;color:#465870;font-size:15px;line-height:1.7;">Wishing you great games and good times,<br /><strong style="color:#10213b;">The CLIFT Team</strong></p>
        </td>
      </tr>
      <tr>
        <td bgcolor="#f4f7fb" style="padding:20px 28px 22px;background:#f4f7fb;border-top:1px solid #e2e8f0;">
          <p style="margin:0 0 6px;color:#10213b;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:1px;">CLIFT | SPORTS TOURNAMENT PLATFORM</p>
          <p style="margin:0 0 14px;color:#2872d7;font-size:11px;font-weight:700;line-height:1.5;letter-spacing:1.5px;">RISE. PLAY. CONQUER.</p>
          <p style="margin:0;color:#637187;font-size:12px;line-height:1.6;">You received this message because your email address was verified on CLIFT. If you did not create this account, you can ignore this email.</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    subject: 'Welcome to CLIFT!',
    text,
    html,
    attachments: [logoAttachment],
  };
};
