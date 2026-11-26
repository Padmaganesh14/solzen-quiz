# OpenAI, PDF processing and OCR

## OpenAI

The key is used **only by the server**. Never put it in a `VITE_*` variable.

```
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini      # any model that supports structured outputs
AI_PROVIDER=openai
```

- Calls use the Responses API with structured outputs (`zodTextFormat`), followed by server-side validation.
- Requests use a 120-second timeout, plus up to 3 tries with exponential backoff on 429/5xx errors and timeouts.
- **Cost estimates** use the per-model prices in *Admin → Settings* (USD per 1M tokens). Check them against your provider's current pricing; they are estimates, not invoices.
- **Quotas**:
  - a per-teacher hourly limit (default 20);
  - a per-institution daily limit (default 50, editable per institution).

  Both count only real model calls; cache hits are free.
- **Cache invalidation**:
  - Admins can invalidate one cached set (*Admin → AI & cache*), or bump the cache version to invalidate everything.
  - Changing the model or the prompt version (`PROMPT_VERSION` in `server/src/services/ai/normalize.ts`) also produces new keys.
  - `cacheTtlDays` sets an optional expiry.

### Misconception tags, revision top-ups and recommendations
- Generated questions carry a short `misconceptionTag` for each wrong option (prompt version `mcq-v2`). Tags are teacher-only and power *Teacher → Mastery → Common misconceptions*.
- *Revision from mistakes* may top up through the same cached pipeline (feature `revision_generation` in `AIUsageLog`, counted against the same quotas). Only subject and topic names are sent.
- Recommendations (`feature: recommendation`) send only aggregated numbers (topic names, percentages, counts), never names or ids. They are cached per student/class per day and capped per institution per day (`LEARNING.recommendations.dailyAiCallsPerInstitution`), with a rule-based fallback.

### Local development without a key
`AI_PROVIDER=mock` uses a deterministic offline generator whose questions are marked `[Demo]`. The server refuses this setting when `NODE_ENV=production`.

## PDF processing

- Uploads are limited to 15 MB, and the file is checked for the `%PDF-` signature (not the filename or MIME type).
- The file is stored in object storage; text is extracted per page with pdf.js (up to 300 pages, 12k characters per page).
- Teachers choose pages. Only selected text is sent to the model, sampled in evenly spaced windows when it exceeds ~24k characters (~6k tokens).

## OCR for scanned PDFs

Uploads go through these states: `uploaded` → `processing` → `ready` (shown as **Completed**) or `failed`.

1. The text layer is read with pdf.js during the upload request (fast).
2. If the document has too little text (scanned pages), it stays `processing` with `stage: "ocr"` and is queued for OCR. Pages are rendered with pdf.js (`@napi-rs/canvas`) and recognised with Tesseract (`tesseract.js`, English data bundled via `@tesseract.js-data/eng`; no network access or system binaries needed). Only pages without a text layer are OCR'd. Progress (`progress.done/total`) is stored on the material and polled by the client.
3. OCR runs in-process, one document at a time (about 4–5 s per page). Work interrupted by a restart is resumed at startup.
4. If OCR still finds too little text, the material is `failed` with an explanation; the teacher can **Retry** (`POST /api/teacher/materials/:id/process`).

Set `OCR_ENABLED=false` to turn OCR off. Scanned uploads are then marked `needs_ocr`, and generation is blocked for them. With OCR on, teachers can also start OCR on an older `needs_ocr` material with **Run OCR**. For heavy volumes, move `runOcr` in `server/src/services/materials.ts` to a separate worker or a cloud OCR API.
