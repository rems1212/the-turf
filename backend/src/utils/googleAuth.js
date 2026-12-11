import { OAuth2Client } from 'google-auth-library';

const googleClient = new OAuth2Client();

export const verifyGoogleCredential = async (idToken, client = googleClient) => {
  const audience = process.env.GOOGLE_CLIENT_ID?.trim();
  if (!audience) {
    throw Object.assign(new Error('Google sign-in is not configured on the server'), {
      status: 503,
      publicMessage: 'Google sign-in is not configured. Add the Google OAuth client ID and try again.',
    });
  }
  if (typeof idToken !== 'string' || !idToken || idToken.length > 8192) {
    throw Object.assign(new Error('A valid Google credential is required'), { status: 400 });
  }

  try {
    const ticket = await client.verifyIdToken({ idToken, audience });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email || payload.email_verified !== true) {
      throw new Error('Google account email is not verified');
    }
    const email = payload.email.trim().toLowerCase();
    const fullName = String(payload.name || email.split('@')[0]).trim().slice(0, 120);
    if (!fullName) throw new Error('Google profile name is unavailable');
    return { email, fullName };
  } catch (error) {
    if (error.status === 503 || error.status === 400) throw error;
    throw Object.assign(new Error('Google credential is invalid or expired'), { status: 401 });
  }
};