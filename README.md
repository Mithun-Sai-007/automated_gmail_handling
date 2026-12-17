# Gmail Auto Reply

A small, single-account Node.js starter that connects one Gmail inbox with Google OAuth and sends a configurable acknowledgement to new inbox messages. It polls every minute, skips common automated or mailing-list mail, and remembers message IDs to avoid replying twice.

> Start locally with a test Gmail account. After connecting, the service replies only to new inbox messages received after Gmail is connected. Change the reply before connecting if you do not want to use the default text.

## Requirements

- Node.js 20 or newer
- A Google Cloud project with the Gmail API enabled
- A Google OAuth 2.0 client ID and client secret

## Configure Google OAuth

1. In Google Cloud Console, create or select a project and enable Gmail API.
2. Configure the OAuth consent screen. While the app is in Testing, add your Gmail address as a test user.
3. Create an OAuth client ID with application type Web application.
4. Add this authorized redirect URI exactly: http://localhost:3000/oauth2callback
5. Create a local .env file from .env.example and add the client ID and secret.
6. Generate an encryption key with Node:

   ~~~sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ~~~

   Copy the output to TOKEN_ENCRYPTION_KEY in .env. Keep .env and the key private; do not commit them.

The app asks for gmail.readonly to find inbox messages and gmail.send to send replies. Google classifies Gmail scopes as sensitive or restricted and may require OAuth verification for public use; a test-user setup is intended for development. See [Google's Gmail scope guide](https://developers.google.com/workspace/gmail/api/auth/scopes) and [OAuth web server guide](https://developers.google.com/identity/protocols/oauth2/web-server).

## Run

~~~sh
npm install
# Copy .env.example to .env, then fill in the Google credentials and encryption key.
npm start
~~~

Open http://localhost:3000 and choose Connect Gmail. Set AUTO_REPLY_TEXT in .env before starting to customize replies. The local server binds only to 127.0.0.1 and checks inbox messages received after connection about once per minute. POLL_SECONDS can change that interval (minimum 30 seconds).

## Data and safety

- OAuth tokens are encrypted in data/app.db using TOKEN_ENCRYPTION_KEY. Keep the key secure with the database; without it, stored tokens cannot be read.
- .env, the SQLite database, and runtime files are excluded from Git.
- Disconnecting removes the local token. You can also revoke the app from your Google Account's third-party connections.
- Replies are marked as handled before sending to favor avoiding duplicates; if a send fails after that point, that message will not be retried automatically.
- This prototype is for one local account. Before hosting it for multiple users, add per-user storage, secure sessions, CSRF protection, HTTPS, deployment secrets, monitoring, and Google's OAuth verification as applicable.
- Avoid connecting a personal inbox until you have tested the reply text and filters with a dedicated test account.
