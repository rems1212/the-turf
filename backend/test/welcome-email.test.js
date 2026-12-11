import assert from 'node:assert/strict';
import test from 'node:test';
import { createWelcomeEmail } from '../src/utils/welcomeEmail.js';

test('welcome emails cover every public account role with a personalized message', () => {
  const expectedRoles = {
    player: {
      welcome: /welcome to the CLIFT sports community\. Discover tournaments/i,
      nextStep: /explore available tournaments/i,
    },
    'turf-owner': {
      welcome: /bring your sports facility into the CLIFT community/i,
      nextStep: /manage your venue listing/i,
    },
    coach: {
      welcome: /join the CLIFT sports community and support athletes and teams/i,
      nextStep: /keep your coaching profile up to date/i,
    },
    scorer: {
      welcome: /your verified Scorer account is ready/i,
      nextStep: /keep your scorer profile up to date/i,
    },
  };

  for (const [role, roleContent] of Object.entries(expectedRoles)) {
    const email = createWelcomeEmail({ fullName: 'Jordan Example', role });
    assert.equal(email.subject, 'Welcome to CLIFT!');
    assert.match(email.text, /CLIFT \| SPORTS TOURNAMENT PLATFORM/);
    assert.match(email.text, /RISE\. PLAY\. CONQUER\./);
    assert.match(email.text, /WELCOME TO CLIFT!/);
    assert.match(email.text, /Hi Jordan,/);
    assert.match(email.text, /Your email address has been verified for your .* account/);
    assert.match(email.text, roleContent.welcome);
    assert.match(email.text, roleContent.nextStep);
    assert.match(email.html, /Hi Jordan,/);
    assert.match(email.html, /EMAIL VERIFIED/);
    assert.match(email.html, /cid:clift-logo/);
    assert.match(email.html, /CLIFT \| SPORTS TOURNAMENT PLATFORM/);
    assert.equal(email.attachments.length, 1);
    assert.equal(email.attachments[0].cid, 'clift-logo');
    assert.ok(Buffer.isBuffer(email.attachments[0].content));
  }
});

test('welcome email HTML escapes the registrant name', () => {
  const email = createWelcomeEmail({ fullName: '<Alex&Jordan>', role: 'player' });
  assert.match(email.html, /&lt;Alex/);
  assert.match(email.html, /&amp;/);
  assert.doesNotMatch(email.html, /<Alex/);
});

test('welcome email uses a safe name fallback, keeps the security notice, and avoids an unverified CTA URL', () => {
  const email = createWelcomeEmail({ fullName: '   ', role: 'coach' });
  const content = `${email.text}\n${email.html}`;

  assert.match(email.text, /Hi there,/);
  assert.match(email.html, /Hi there,/);
  assert.match(content, /If you did not create this account, you can ignore this email\./);
  assert.match(email.text, /EXPLORE CLIFT/);
  assert.match(email.html, /Sign in to your CLIFT account when you are ready to get started\./);
  assert.doesNotMatch(email.html, /<a\b|href\s*=/i);
  assert.doesNotMatch(content, /\b(?:undefined|null)\b/i);
});

test('welcome email is not generated for unsupported account roles', () => {
  assert.equal(createWelcomeEmail({ fullName: 'Admin User', role: 'admin' }), null);
});
