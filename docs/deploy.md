# Deployment: Vercel (frontend) + Render (API) + MongoDB Atlas

The frontend proxies `/api/*` to the API through a Vercel rewrite. Auth cookies are therefore first-party (`SameSite=Lax`) and are not blocked as third-party cookies.

## 1. File storage
Uploaded PDFs are stored in the MongoDB database itself (GridFS bucket `materials`, `STORAGE_DRIVER=mongodb`), so no object store is needed and files survive restarts and redeploys. They are streamed only through authorised API routes. Each PDF (up to 15 MB) counts towards your Atlas storage quota; the free M0 tier has 512 MB in total.

Render's instance disk is wiped on every restart, deploy and free-plan spin-down, which is why `STORAGE_DRIVER=local` is refused in production. An S3-compatible bucket (`STORAGE_DRIVER=s3` with the `S3_*` variables) remains supported but is optional.

## 2. API on Render
Either apply the `render.yaml` Blueprint at the repository root (Render → *New* → *Blueprint*), or create a **Web Service** by hand:
  - Root directory: leave empty (the repository root). The API depends on the `shared` workspace, so it must be installed from the root, not from `server/`.
  - Build command: `npm ci --include=dev && npm run build -w server` (`--include=dev` because `NODE_ENV=production` would otherwise skip the build tools)
  - Start command: `npm start -w server`
  - Health check path: `/health`
  - Environment: `NODE_VERSION=22`
- Environment variables:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas connection string (see docs/atlas.md) |
| `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_PEPPER` | two different 48+ byte random strings |
| `COOKIE_SECURE` | `true` |
| `APP_URL` | `https://your-app.vercel.app` (used in invitation/reset links) |
| `CORS_ORIGINS` | `https://your-app.vercel.app` (required; no `*`, no trailing slash; comma-separate several) |
| `AI_PROVIDER` | `gemini` or `openai` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | when `AI_PROVIDER=gemini` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | when `AI_PROVIDER=openai`, see docs/openai.md |
| `GOOGLE_CLIENT_ID` | optional, see docs/google-oauth.md |
| `STORAGE_DRIVER` | `mongodb` (the default when unset) |
| `SMTP_URL`, `MAIL_FROM` | optional, e.g. `smtps://user:pass@smtp.example.com:465` |

The server refuses to start in production with mock AI, a missing `GEMINI_API_KEY` when `AI_PROVIDER=gemini`, local storage, insecure cookies, a missing database URI, or missing/wildcard `CORS_ORIGINS` / `APP_URL`.

Add Render's outbound IPs to Atlas *Network Access*.

## 3. Frontend on Vercel
- Import the repository.
  - Root directory: `client`
  - Framework preset: Vite
  - Install command: `cd .. && npm ci`
  - Build command: `npm run build`
  - Output: `dist`
- Edit `client/vercel.json` and replace `YOUR-RENDER-SERVICE.onrender.com` with your Render hostname.
- No API URL variable is needed: the browser calls `/api` on the Vercel domain and the rewrite forwards it, which keeps auth cookies first-party.
- Optional env: `VITE_APP_NAME`. Don't put secrets in `VITE_*` variables; they are shipped to browsers.

## 4. First admin
Seeding is disabled in production. Create the first platform admin once from a trusted machine with `MONGODB_URI` set:

```bash
cd server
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
