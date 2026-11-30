# AI pipeline

The app calls `generateStory(input)` and `continueStory(story)` in `web/js/providers.js`. Without an API address in `web/js/config.js` they run the on-device demo generator; with one, they call the API below.

API keys must live on the server. Never put them in the front end.

## Implementation

The API lives in `server/` (a Cloudflare Worker). Setup and keys: [BACKEND_SETUP.md](BACKEND_SETUP.md).

| Endpoint | What it does |
| --- | --- |
| `GET /api/me` | Plan (free or premium), stories used today, daily limit, maximum scenes |
| `POST /api/stories` | `{ prompt, lang, genre, style, scenes }`. Returns `{ story, usage }` |
| `POST /api/stories/:id/continue` | Adds one scene to your own story. Returns `{ scene, usage }` |
| `POST /api/stories/:id/report` | Flags a story for review |
| `GET /api/admin/reports` | Moderation queue (`Authorization: Bearer ADMIN_TOKEN`) |
| `GET /media/:storyId/:file` | Scene pictures (JPEG) and narration (MP3) |

Every request carries the install ID in `X-User-Id`. Errors use `{ error }` with these codes: `daily_limit` (429), `free_capacity` and `busy` (503), `generation_failed` (500), `bad_input` (400).

## Generation steps

1. Check the plan (RevenueCat, cached for 10 minutes) and take one story from today's allowance. Free users also count against the per-IP and global caps. The story is refunded if anything below fails.
2. **Text:** Gemini with a JSON schema returns a title and, per scene, `text` written directly in the story language, an `en` translation and an English `visual` description. The system prompt keeps stories family-friendly. Providers are tried in order: OpenAI (premium, if configured), paid Gemini (premium, if configured), free Gemini, then a Workers AI model as a fallback.
3. **Pictures:** Workers AI (FLUX schnell) paints each scene from `visual` plus a style preset. They run in parallel. If one fails, that scene uses the app's drawn art.
4. **Narration:** Premium users get Workers AI narration (Deepgram Aura 2) for English stories. Everyone else, and every other language, hears the device's built-in voice. Cloudflare retired MeloTTS on 20 November 2026.
5. The story and its media are saved in a Durable Object (Cloudflare's built-in storage, no database to set up) and served from `/media/...`.

## Video

Real image-to-video costs far more per clip than everything else combined, so it isn't used yet. Each AI picture plays with a slow push-in and drift, so scenes look like short clips at no cost. Real clips are a good future Premium feature: add a step after the pictures that calls an image-to-video model and saves a `video` URL per scene.

## Testing without keys

```bash
cd server && npm install && npm test
```

This runs the API locally with mock AI and mock billing.
