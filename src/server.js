import 'dotenv/config';
import express from 'express';
import { google } from 'googleapis';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'TOKEN_ENCRYPTION_KEY']) {
  if (!process.env[name]) throw new Error(name + ' is required');
}
const key = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, 'base64');
if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be base64 for exactly 32 bytes');
const port = Number(process.env.PORT || 3000);
const pollSeconds = Math.max(30, Number(process.env.POLL_SECONDS || 60));
const replyText = process.env.AUTO_REPLY_TEXT || 'Thanks for your email. I received it and will get back to you soon.';
mkdirSync('data', { recursive: true });
const db = new Database(path.resolve('data/app.db'));
db.pragma('journal_mode = WAL');
db.exec('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), email TEXT NOT NULL, token BLOB NOT NULL, connected_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS handled (message_id TEXT PRIMARY KEY, handled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);');
const oauth = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, process.env.GOOGLE_REDIRECT_URI);
const app = express();
const pendingStates = new Map();
const encrypt = value => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};
const decrypt = value => {
  const bytes = Buffer.from(value);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
};
const storedAccount = () => db.prepare('SELECT email, token FROM settings WHERE id=1').get();
function getAccount() {
  const row = storedAccount();
  if (!row) return null;
  oauth.setCredentials(decrypt(row.token));
  return { client: oauth, email: row.email, connectedAt: row.connected_at };
}
const header = (headers, name) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || '';
const b64url = value => Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
let polling = false;
async function pollInbox() {
  if (polling) return;
  const account = getAccount();
  if (!account) return;
  polling = true;
  try {
    const gmail = google.gmail({ version: 'v1', auth: account.client });
    const { data } = await gmail.users.messages.list({ userId: 'me', q: `in:inbox -from:me after:${account.connectedAt}`, maxResults: 100 });
    for (const item of data.messages || []) {
      if (db.prepare('SELECT 1 FROM handled WHERE message_id=?').get(item.id)) continue;
      const { data: message } = await gmail.users.messages.get({ userId: 'me', id: item.id, format: 'metadata', metadataHeaders: ['From', 'Subject', 'Auto-Submitted', 'Precedence', 'List-Id', 'Message-ID', 'References'] });
      const headers = message.payload?.headers || [];
      const from = header(headers, 'From');
      const address = (from.match(/<([^>]+)>/)?.[1] || from).trim();
      const auto = header(headers, 'Auto-Submitted').toLowerCase();
      const precedence = header(headers, 'Precedence').toLowerCase();
      const skip = !address || address.toLowerCase() === account.email.toLowerCase() || /no[-_]?reply|mailer-daemon/i.test(address) || (auto && auto !== 'no') || /bulk|list|junk/.test(precedence) || Boolean(header(headers, 'List-Id'));
      if (skip) {
        db.prepare('INSERT OR IGNORE INTO handled(message_id) VALUES (?)').run(item.id);
        continue;
      }
      // Mark before sending to avoid duplicate replies if the server stops after Gmail accepts one.
      db.prepare('INSERT OR IGNORE INTO handled(message_id) VALUES (?)').run(item.id);
      const subject = header(headers, 'Subject');
      const originalId = header(headers, 'Message-ID');
      const references = [header(headers, 'References'), originalId].filter(Boolean).join(' ');
      const raw = [
        'To: ' + address,
        'Subject: ' + (/^re:/i.test(subject) ? subject : 'Re: ' + subject),
        ...(originalId ? ['In-Reply-To: ' + originalId] : []),
        ...(references ? ['References: ' + references] : []),
        'Auto-Submitted: auto-replied',
        'Content-Type: text/plain; charset=utf-8', 'MIME-Version: 1.0', '', replyText
      ].join('\r\n');
      await gmail.users.messages.send({ userId: 'me', requestBody: { raw: b64url(raw), threadId: message.threadId } });
      console.log('Auto-replied to', address, 'for message', item.id);
    }
  } catch (error) {
    console.error('Inbox poll failed:', error.message);
  } finally { polling = false; }
}
app.get('/', (_req, res) => {
  const account = storedAccount();
  const safeEmail = account?.email.replace(/[&<>"']/g, '');
  res.type('html').send('<!doctype html><meta charset="utf-8"><title>Gmail Auto Reply</title><h1>Gmail Auto Reply</h1>' +
    (account ? '<p>Connected as ' + safeEmail + '</p><form method="post" action="/disconnect"><button>Disconnect Gmail</button></form>' : '<p><a href="/auth/google">Connect Gmail</a></p>') +
    '<p>Auto reply is ' + (account ? 'active' : 'inactive') + '. Configure AUTO_REPLY_TEXT in .env.</p>');
});
app.get('/auth/google', (_req, res) => {
  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, Date.now() + 10 * 60_000);
  res.redirect(oauth.generateAuthUrl({ access_type: 'offline', prompt: 'consent', state, scope: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'] }));
});
app.get('/oauth2callback', async (req, res) => {
  const expiry = pendingStates.get(req.query.state);
  pendingStates.delete(req.query.state);
  if (!expiry || expiry < Date.now() || req.query.error) return res.status(400).send('Authorization cancelled or expired. Return home and try again.');
  try {
    const { tokens } = await oauth.getToken(String(req.query.code || ''));
    oauth.setCredentials(tokens);
    const gmail = google.gmail({ version: 'v1', auth: oauth });
    const { data } = await gmail.users.getProfile({ userId: 'me' });
    db.prepare('INSERT INTO settings(id,email,token,connected_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email, token=excluded.token, connected_at=excluded.connected_at').run(data.emailAddress, encrypt(tokens), Math.floor(Date.now() / 1000));
    res.redirect('/');
    void pollInbox();
  } catch (error) {
    console.error('OAuth callback failed:', error.message);
    res.status(500).send('Could not connect Gmail. Check server logs and OAuth settings.');
  }
});
app.post('/disconnect', (_req, res) => { db.prepare('DELETE FROM settings WHERE id=1').run(); res.redirect('/'); });
app.get('/health', (_req, res) => res.json({ ok: true, connected: Boolean(storedAccount()) }));
const server = app.listen(port, '127.0.0.1', () => console.log('Listening on http://localhost:' + port));
setInterval(() => void pollInbox(), pollSeconds * 1000);
setInterval(() => { for (const [state, expiry] of pendingStates) if (expiry < Date.now()) pendingStates.delete(state); }, 60_000);
process.on('SIGINT', () => server.close(() => { db.close(); process.exit(0); }));
