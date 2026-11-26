# Deployment: Vercel (frontend) + Render (API) + MongoDB Atlas + S3/R2

The frontend proxies `/api/*` to the API through a Vercel rewrite. Auth cookies are therefore first-party (`SameSite=Lax`) and are not blocked as third-party cookies.

## 1. Object storage
Create a **private** bucket on AWS S3 or Cloudflare R2 (or another S3-compatible service) and an access key limited to that bucket. Files are served only through short-lived presigned URLs after authorisation.

## 2. API on Render
- New **Web Service** from the repository.
  - Root directory: `feature`
  - Build command: `npm ci && npm run build -w server`
  - Start command: `npm start -w server`
  - Health check path: `/health`
- Environment variables:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas connection string (see docs/atlas.md) |
| `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER` | two different 48+ byte random strings |
| `COOKIE_SECURE` | `true` |
| `APP_URL` | `https://your-app.vercel.app` (used in invitation/reset links) |
| `CORS_ORIGINS` | `https://your-app.vercel.app` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | see docs/openai.md |
| `GOOGLE_CLIENT_ID` | optional, see docs/google-oauth.md |
| `STORAGE_DRIVER` | `s3` |
| `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | bucket credentials |
| `S3_ENDPOINT` | only for R2/MinIO, e.g. `https://<account>.r2.cloudflarestorage.com` |
| `SMTP_URL`, `MAIL_FROM` | optional, e.g. `smtps://user:pass@smtp.example.com:465` |

The server refuses to start in production with mock AI, local storage, insecure cookies or a missing database URI.

Add Render's outbound IPs to Atlas *Network Access*.

## 3. Frontend on Vercel
- Import the repository.
  - Root directory: `feature/client`
  - Framework preset: Vite
  - Install command: `cd .. && npm ci`
  - Build command: `npm run build`
  - Output: `dist`
- Edit `client/vercel.json` and replace `YOUR-RENDER-SERVICE.onrender.com` with your Render hostname.
- Optional env: `VITE_APP_NAME`. Don't put secrets in `VITE_*` variables; they are shipped to browsers.

## 4. First admin
Seeding is disabled in production. Create the first platform admin once from a trusted machine with `MONGODB_URI` set:

```bash
cd feature/server
MONGODB_URI="mongodb+srv://..." ADMIN_EMAIL=you@example.com npx tsx src/scripts/create-admin.ts
# Prints a one-time temporary password, or set ADMIN_PASSWORD yourself.
```

Sign in, change the password, then create institutions from *Admin → Institutions*.

## Production checklist
- [ ] `.env` files are not committed (`git status` clean of `.env`)
- [ ] Secrets are unique per environment and rotated if they were ever shared
- [ ] Atlas network access restricted; database user scoped to the app database
- [ ] Bucket is private
- [ ] Model prices in *Admin → Settings* reviewed
- [ ] `npm audit --omit=dev` clean
