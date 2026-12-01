// Fills in missing interface text for every language, using Gemini.
//
//   GEMINI_API_KEY=... node scripts/translate.mjs            # all languages
//   GEMINI_API_KEY=... node scripts/translate.mjs fr de      # only some
//
// English (web/locales/en.json) is the source. For each other locale file, keys that are
// missing are translated in one request per language. Placeholders like {name} must survive,
// or that string is skipped (the app then shows English for it). Existing translations are
// never overwritten, so hand-reviewed text is safe. Machine translations should still be
// reviewed by native speakers before a big launch.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
if (!KEY) { console.error('Set GEMINI_API_KEY'); process.exit(1); }

const dir = new URL('../web/locales/', import.meta.url);
const en = JSON.parse(readFileSync(new URL('en.json', dir), 'utf8'));
const names = { zh: 'Simplified Chinese', hi: 'Hindi', es: 'Spanish', fr: 'French', ar: 'Arabic', bn: 'Bengali', pt: 'Brazilian Portuguese', ru: 'Russian', ur: 'Urdu', id: 'Indonesian', de: 'German', ja: 'Japanese', sw: 'Swahili', tr: 'Turkish', ko: 'Korean', vi: 'Vietnamese', it: 'Italian', tl: 'Filipino', fa: 'Persian' };
const only = process.argv.slice(2);
const placeholders = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

async function translate(lang, entries) {
  const prompt = `Translate the values of this JSON object from English to ${names[lang] || lang} for the interface of a story and character-chat app called Storyverse.
Rules: keep every key exactly; keep placeholders like {name}, {n}, {lang} unchanged; keep emoji and symbols; use natural, friendly app wording (short, like real app buttons); "Premium" may stay as is; return only the JSON object.
${JSON.stringify(Object.fromEntries(entries), null, 1)}`;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return JSON.parse(data.candidates[0].content.parts.map((p) => p.text).join(''));
}

let total = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json').sort()) {
  const lang = file.replace('.json', '');
  if (only.length && !only.includes(lang)) continue;
  const path = new URL(file, dir);
  const dict = JSON.parse(readFileSync(path, 'utf8'));
  const missing = Object.entries(en).filter(([k]) => !(k in dict));
  if (!missing.length) { console.log(`${lang}: complete`); continue; }
  // Translate in batches. A batch that keeps failing (rate limits, or a malformed JSON reply
  // caused by one tricky string) is split in half until the bad string is isolated and skipped.
  const out = {};
  async function run(batch, depth = 0) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { Object.assign(out, await translate(lang, batch)); return; }
      catch (err) {
        const limited = String(err.message).includes('429');
        if (!limited && batch.length > 1) break;
        if (attempt === 3) { console.warn(`${lang}: skipped ${batch.map(([k]) => k).join(', ')} (${err.message.slice(0, 80)})`); return; }
        await new Promise((r) => setTimeout(r, (limited ? attempt * 20 : 3) * 1000));
      }
    }
    const mid = Math.ceil(batch.length / 2);
    await run(batch.slice(0, mid), depth + 1);
    await run(batch.slice(mid), depth + 1);
  }
  for (let i = 0; i < missing.length; i += 30) await run(missing.slice(i, i + 30));
  let added = 0;
  for (const [k, v] of missing) {
    const tr = out[k];
    if (typeof tr === 'string' && tr.trim() && placeholders(tr) === placeholders(v)) { dict[k] = tr.trim(); added++; }
  }
  // Keep the same key order as English, so files are easy to compare.
  const ordered = Object.fromEntries([...Object.keys(en).filter((k) => k in dict).map((k) => [k, dict[k]]), ...Object.entries(dict).filter(([k]) => !(k in en))]);
  writeFileSync(path, JSON.stringify(ordered, null, 2) + '\n');
  total += added;
  console.log(`${lang}: added ${added} of ${missing.length}`);
  await new Promise((r) => setTimeout(r, 6000)); // stay under the per-minute limit
}
console.log(`Done: ${total} strings added.`);
