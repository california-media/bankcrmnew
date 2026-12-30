const test = require('node:test'); const assert = require('node:assert/strict');
const { firstName } = require('../utils/coinsShape');

test('firstName', () => {
  assert.equal(firstName('Omar Khan'), 'Omar');
  assert.equal(firstName('HAFIZ,MUHAMMAD,QAMAR,,,'), 'Hafiz');
  assert.equal(firstName('  maya '), 'maya');
  assert.equal(firstName(undefined), '');
});

test('partner welcome email shows the name and code, with the name escaped', () => {
  const { partnerWelcomeHtml, partnerWelcomeText, partnerWelcomeSubject } = require('../utils/partnerWelcomeEmail');
  const html = partnerWelcomeHtml({ name: 'Omar <b>', code: 'A3F91C2E', appUrl: 'https://app.mysilah.ae' });
  assert.match(html, /Welcome aboard, Omar &lt;b&gt;!/);
  assert.match(html, /A3F91C2E/);
  assert.match(html, /cid:logo/);
  assert.match(html, /cid:qr/);
  assert.match(html, /href="https:\/\/app\.mysilah\.ae\/terms"/);
  assert.match(partnerWelcomeText({ name: 'Omar', code: 'A3F91C2E', appUrl: 'https://app.mysilah.ae' }), /Your partner code: A3F91C2E/);
  assert.equal(partnerWelcomeSubject({ name: 'Omar' }), 'Welcome aboard, Omar! Your MySilah partner code');
});

test('welcome email for a small agency says so and shows the code its agents join with', () => {
  const { partnerWelcomeHtml, partnerWelcomeText } = require('../utils/partnerWelcomeEmail');
  const partner = { name: 'Omar', code: 'A3F91C2E', appUrl: 'https://app.mysilah.ae' };
  const small = { ...partner, smallAgency: true, joinCode: 'SA12CD34' };

  const html = partnerWelcomeHtml(small);
  assert.match(html, />SMALL AGENCY</);
  assert.match(html, /registered <strong>MySilah Small Agency<\/strong>/);
  assert.match(html, /CODE FOR YOUR AGENTS/);
  assert.match(html, /SA12CD34/);
  assert.match(html, /A3F91C2E/);
  assert.match(html, /registered as a Small Agency with MySilah/);
  assert.doesNotMatch(html, /Referral Partner/i);

  const text = partnerWelcomeText(small);
  assert.match(text, /registered MySilah Small Agency/);
  assert.match(text, /Code for your agents: SA12CD34/);
  assert.match(text, /Your partner code: A3F91C2E/);

  // Everybody else gets the same email as before
  assert.match(partnerWelcomeHtml(partner), /REFERRAL PARTNER/);
  assert.match(partnerWelcomeHtml(partner), /registered as a Referral Partner with MySilah/);
  assert.doesNotMatch(partnerWelcomeHtml(partner), /CODE FOR YOUR AGENTS|Small Agency/i);
  assert.doesNotMatch(partnerWelcomeText(partner), /Code for your agents|Small Agency/i);
});

test('welcome email sender: a small agency gets its own wording', async (t) => {
  const WelcomeEmailTemplate = require('../models/WelcomeEmailTemplate');
  const EmailSettings = require('../models/EmailSettings');
  const nodemailer = require('nodemailer');
  const { encrypt } = require('../utils/secretBox');
  const sent = [];
  t.mock.method(WelcomeEmailTemplate, 'getSingleton', async () => ({ enabled: false }));
  t.mock.method(EmailSettings, 'getSingleton', async () => ({ host: 'smtp.example.com', port: 587, user: 'u', passEncrypted: encrypt('p'), fromEmail: 'a@example.com' }));
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async (m) => { sent.push(m); } }));
  const { sendPartnerWelcomeEmail } = require('../utils/email');
  await sendPartnerWelcomeEmail({ to: 'x@example.com', user: { name: 'Omar', referralCode: 'A3F91C2E', isSuperAgent: true, isSmallAgency: true, superAgentCode: 'SA12CD34' } });
  await sendPartnerWelcomeEmail({ to: 'y@example.com', user: { name: 'Sara', referralCode: 'B3F91C2E', isSuperAgent: true, superAgentCode: 'SB12CD34' } });
  assert.match(sent[0].html, /CODE FOR YOUR AGENTS/);
  assert.match(sent[0].text, /SA12CD34/);
  assert.doesNotMatch(sent[1].html, /CODE FOR YOUR AGENTS/);
});
