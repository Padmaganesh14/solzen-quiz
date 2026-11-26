# Google sign-in

Google sign-in uses Google Identity Services. The browser gets an ID token, and the API verifies it with `google-auth-library`, checking the audience and `email_verified`.

Linking rules:
- A Google account can **only** sign into an existing portal account.
- The account is matched by a previously linked Google `sub`, or else by the verified email address stored on the account. The `sub` is linked on first use.
- An invited account that signs in with its registered email is activated.
- The role selected on the login page must match the account's role. Google sign-in never creates accounts, institutions or admins.

## Setup

1. In Google Cloud Console → *APIs & Services* → *OAuth consent screen*, configure the app (internal or external) and add your domain.
2. *Credentials* → *Create credentials* → *OAuth client ID* → **Web application**.
3. **Authorized JavaScript origins**: add every origin that serves the frontend, e.g. `http://localhost:5173` and `https://your-app.vercel.app`. No redirect URIs are needed for this flow.
4. Copy the client ID into `server/.env`:

   ```
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   ```

   The frontend reads it from `GET /api/auth/config`, so there is no separate client variable. The button appears only when it is set.
5. Make sure users who should use Google have their Google email saved on their portal account. Institutions set it when creating students and teachers.
