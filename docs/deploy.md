# Deployment: Vercel (frontend) + Render (API) + MongoDB Atlas

The frontend proxies `/api/*` to the API through a Vercel rewrite. Auth cookies are therefore first-party (`SameSite=Lax`) and are not blocked as third-party cookies.

## 1. File storage
Uploaded PDFs are stored in the MongoDB database itself (GridFS bucket `materials`, `STORAGE_DRIVER=mongodb`), so no object store is needed and files survive restarts and redeploys. They are streamed only through authorised API routes. Each PDF (up to 20 MB) counts towards your Atlas storage quota; the free M0 tier has 512 MB in total.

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

## 5. Releasing Phases 1 and 2 over the live version

Nothing needs migrating: the new version only adds fields, indexes and collections, which it creates on its first start. No new environment variables or services are needed.

**Before**

1. Check that the Atlas cluster runs MongoDB 4.4 or newer.
2. Back up the database. The free Atlas tier has no automatic backups, so run `mongodump --uri "<MONGODB_URI>" --archive=solzen-before-v1.gz --gzip` from a trusted machine, keep the file private, and check that it is not empty.
3. Note the current deployment in Render and in Vercel. These are what you would go back to.
4. Choose a time when no exam is running. Restarting the API interrupts question generation; students' saved answers are kept.

**Release: server first, then client**

1. Push the branch without merging it. Vercel then builds only a preview, if previews are on. If that preview uses the live API, do not sign in to it before step 3.
2. In Render, use *Manual Deploy → Deploy a specific commit* with the last commit of the branch. Wait until `/health` answers and the log shows no errors.
3. The live site still has the old client. Check that an existing teacher and student can sign in and see their quizzes and results.
4. Merge to `main`. Vercel publishes the new client, and Render may deploy the same code once more.
5. With a test class: generate a quiz, confirm the answer checks, publish, assign, take it as a student, and read the feedback. This is the first use of the real AI, so read the questions and explanations closely.
6. Ask teachers to wait with numeric and mixed-difficulty quizzes until step 5 is done. Until then you can roll back freely.

Optional, once, after the release: `node dist/scripts/backfill-question-bank.js` in the Render shell (folder `server`) marks questions that were already published as approved, so they can be reused.

**Rolling back**

First check whether the new version's data would be unsafe on the old server:

```js
db.quizversions.countDocuments({ 'questions.numeric': { $exists: true } }) // must be 0
db.quizzes.countDocuments({ difficulty: 'Mixed' })                         // should be 0
```

- **Both are 0:** in Vercel choose *Instant Rollback*, then in Render roll back to the noted deployment. Leave the database as it is: the old version ignores the new fields and collections.
- **Numeric quizzes exist:** do not roll the server back, because the old version shows students the answer. Fix the problem in a new release. If you have to go back, close every assignment of those quizzes first.
- **Only Mixed quizzes exist:** rolling back is safe for students, but the old version cannot save changes to those quizzes.
- Restore the backup only if data was damaged. It removes everything saved after the backup, including students' attempts.

## Production checklist
- [ ] `.env` files are not committed (`git status` clean of `.env`)
- [ ] Secrets are unique per environment and rotated if they were ever shared
- [ ] Atlas network access restricted; database user scoped to the app database
- [ ] Bucket is private
- [ ] Model prices in *Admin → Settings* reviewed
- [ ] `npm audit --omit=dev` clean
