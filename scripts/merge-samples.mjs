// Merges the parts made by parallel runs of make-samples.mjs (OUT_PART files) into
// web/js/samples-gen.js, keeping the order of scripts/samples/plan.json.
//   node scripts/merge-samples.mjs parts/*.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = new URL('../web/js/samples-gen.js', import.meta.url);
const plan = JSON.parse(readFileSync(new URL('./samples/plan.json', import.meta.url), 'utf8'));
const src = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '{"stories":[],"dramas":[],"characters":{}}';
const data = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));

let added = 0;
for (const file of process.argv.slice(2)) {
  if (!existsSync(file)) continue;
  const part = JSON.parse(readFileSync(file, 'utf8'));
  for (const s of part.stories || []) if (!data.stories.some((x) => x.key === s.key)) { data.stories.push(s); added++; }
  for (const d of part.dramas || []) { // a newly made drama replaces the older one
    data.dramas = data.dramas.filter((x) => x.key !== d.key);
    data.dramas.push(d);
    added++;
  }
  for (const [k, v] of Object.entries(part.characters || {})) if (!data.characters[k]) { data.characters[k] = v; added++; }
}
const order = (list, keys) => list.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
order(data.stories, plan.stories.map((p) => p.key));
order(data.dramas, plan.dramas.map((p) => p.key));
writeFileSync(OUT, `// Made by scripts/make-samples.mjs. Don't edit by hand: change scripts/samples/plan.json instead.\nexport const GENERATED = ${JSON.stringify(data, null, 1)};\n`);
console.log(`Added ${added}. Now ${data.stories.length} stories, ${data.dramas.length} dramas, ${Object.keys(data.characters).length} character portraits.`);
