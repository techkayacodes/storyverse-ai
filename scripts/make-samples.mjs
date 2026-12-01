// Makes the app's sample content with the real AI: stories and dramas in every language (from
// scripts/samples/plan.json), and portraits for the sample characters. The results, with links to
// their pictures on the Storyverse server, are saved to web/js/samples-gen.js, which the app ships.
//
//   API_BASE=https://storyverse-api.<you>.workers.dev node scripts/make-samples.mjs
//
// It's resumable: items already in samples-gen.js are skipped, and it stops early (saving what it
// has) if the picture service runs out of its daily allowance. Run it again the next day to finish.
// Items are made private (not in the community feed); the app shows them as Storyverse samples.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.API_BASE || '').replace(/\/$/, '');
if (!API) throw new Error('Set API_BASE');
const MAX = Number(process.env.MAX_ITEMS || 200);
const OUT = new URL('../web/js/samples-gen.js', import.meta.url);
// Only with the server that draws characters from portraits; otherwise the samples would be
// saved with older pictures and never remade.
const health = await (await fetch(`${API}/api/health`)).json().catch(() => ({}));
if (!health.features?.includes('cast-portraits')) {
  console.log('The live API is an older version without character portraits. Deploy the new server first, then run this again.');
  process.exit(0);
}
const plan = JSON.parse(readFileSync(new URL('./samples/plan.json', import.meta.url), 'utf8'));

const load = () => {
  if (!existsSync(OUT)) return { stories: [], dramas: [], characters: {} };
  const src = readFileSync(OUT, 'utf8');
  return JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
};
const data = load();
// Splitting the work (the Samples workflow runs several of these at once):
//   ONLY=stories|dramas|characters   just that kind
//   PART=1/2                         every other item of that kind (part 1 of 2)
//   OUT_PART=file.json               write only what this run made to that file, to be merged
//                                    into samples-gen.js afterwards by scripts/merge-samples.mjs
const ONLY = process.env.ONLY || '';
const [partN, partOf] = (process.env.PART || '1/1').split('/').map(Number);
const mineToDo = (i) => (i % partOf) === partN - 1;
const fresh = { stories: [], dramas: [], characters: {} };
const save = () => {
  if (process.env.OUT_PART) { writeFileSync(process.env.OUT_PART, JSON.stringify(fresh)); return; }
  writeFileSync(OUT, `// Made by scripts/make-samples.mjs. Don't edit by hand: change scripts/samples/plan.json instead.\nexport const GENERATED = ${JSON.stringify(data, null, 1)};\n`);
};

// A fresh guest ID every 30 items keeps each one well inside the daily limits.
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let made = 0;
const userFor = () => `sv-samples-${run}-${Math.floor(made / 30)}`;

async function call(path, body) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-User-Id': userFor() }, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
    const out = await res.json().catch(() => ({}));
    if (res.ok) return out;
    console.log(`  ${path} HTTP ${res.status} ${out.error || ''} (attempt ${attempt})`);
    if (res.status === 429 || res.status === 400) return null;
    await new Promise((r) => setTimeout(r, 8000 * attempt));
  }
  return null;
}

// One item missing some pictures is usually that item (the image service refused a prompt): skip
// it. Several items in a row with no pictures at all means the allowance ran out: stop.
let outOfPictures = false;
let emptyInARow = 0;
function checkPictures(what, urls) {
  const have = urls.filter(Boolean).length;
  console.log(`  ${have}/${urls.length} pictures`);
  emptyInARow = have === 0 ? emptyInARow + 1 : 0;
  if (emptyInARow >= 3) { outOfPictures = true; console.log('Stopping: 3 items in a row came back with no pictures (picture allowance used up?).'); }
  if (have < urls.length) { console.log(`  skipping ${what}: not all pictures were made`); return false; }
  return true;
}

const strip = ({ mine, owner, usage, creator, ...x }) => ({ ...x, author: 'Storyverse', likes: 0 });

// ---- stories ----
const haveStory = new Set(data.stories.map((s) => s.key));
for (const [i, p] of plan.stories.entries()) {
  if ((ONLY && ONLY !== 'stories') || !mineToDo(i)) continue;
  if (outOfPictures || made >= MAX) break;
  if (haveStory.has(p.key)) continue;
  console.log(`story ${p.key}: ${p.prompt}`);
  let r = null;
  for (let attempt = 1; attempt <= 2 && !outOfPictures; attempt++) {
    const got = await call('/api/stories', { prompt: p.prompt, lang: p.lang, genre: p.genre, style: p.style, romance: p.romance, scenes: 4, public: false });
    made++;
    if (got?.story && checkPictures(p.key, [...got.story.scenes.map((s) => s.image), ...(got.story.cast || []).map((c) => c.image)])) { r = got; break; }
  }
  if (!r) continue;
  data.stories.push({ key: p.key, ...strip(r.story) });
  fresh.stories.push(data.stories.at(-1));
  save();
  console.log(`  saved: ${r.story.title}`);
}

// ---- dramas: episode 1 and 2 ----
const haveDrama = new Set(data.dramas.map((d) => d.key));
for (const [i, p] of plan.dramas.entries()) {
  if ((ONLY && ONLY !== 'dramas') || !mineToDo(i)) continue;
  if (outOfPictures || made >= MAX) break;
  if (haveDrama.has(p.key)) continue;
  console.log(`drama ${p.key}: ${p.prompt}`);
  let d = null;
  for (let attempt = 1; attempt <= 2 && !outOfPictures; attempt++) {
    const got = await call('/api/dramas', { prompt: p.prompt, lang: p.lang, genre: p.genre, style: p.style, romance: p.romance, public: false });
    made++;
    if (got?.drama && checkPictures(p.key, [...got.drama.episodes[0].scenes.map((s) => s.image), ...got.drama.cast.map((c) => c.image)])) { d = got.drama; break; }
  }
  if (!d) continue;
  const e2 = await call(`/api/dramas/${d.id}/next`, {});
  made++;
  if (e2?.episode && e2.episode.scenes.every((s) => s.image)) d.episodes.push(e2.episode);
  data.dramas.push({ key: p.key, ...strip(d), episodesMade: d.episodes.length, episodesTotal: d.plan.length });
  fresh.dramas.push(data.dramas.at(-1));
  save();
  console.log(`  saved: ${d.title} (${d.episodes.length} episodes)`);
}

// ---- portraits for the sample characters ----
const src = readFileSync(new URL('../web/js/characters.js', import.meta.url), 'utf8');
const literal = src.slice(src.indexOf('[', src.indexOf('export const SEED_CHARACTERS')), src.indexOf('\n];', src.indexOf('export const SEED_CHARACTERS')) + 2);
const seeds = Function(`return ${literal}`)();
for (const [i, c] of seeds.entries()) {
  if ((ONLY && ONLY !== 'characters') || !mineToDo(i)) continue;
  if (outOfPictures || made >= MAX) break;
  if (data.characters[c.seedId]) continue;
  console.log(`character ${c.seedId}: ${c.name}`);
  const { seedId, ...fields } = c;
  let r = null;
  for (let attempt = 1; attempt <= 2 && !outOfPictures; attempt++) {
    const got = await call('/api/characters', { ...fields, lang: c.lang, style: c.style });
    made++;
    if (got?.character && checkPictures(c.seedId, [got.character.image, got.character.face])) { r = got; break; }
  }
  if (!r) continue;
  data.characters[c.seedId] = { image: r.character.image, face: r.character.face };
  fresh.characters[c.seedId] = data.characters[c.seedId];
  save();
}

save();
const made_ = `${fresh.stories.length} stories, ${fresh.dramas.length} dramas, ${Object.keys(fresh.characters).length} character portraits`;
if (process.env.OUT_PART) {
  console.log(`\nThis part made ${made_}.${outOfPictures ? ' It stopped early: run the workflow again later to finish.' : ''}`);
} else {
  const left = plan.stories.length - data.stories.length + plan.dramas.length - data.dramas.length + seeds.length - Object.keys(data.characters).length;
  console.log(`\nMade ${made_}. ${left ? `${left} still to make: run this again later.` : 'Everything is made.'}`);
}
