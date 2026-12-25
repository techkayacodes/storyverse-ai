// Tries the real voice and video models with the server's own code, and has Gemini listen to and
// watch the results, so quality problems show up before a deploy. Used by the "AI lab" workflow.
//   VIDEO=1 also films one short 360p clip (about $0.20).
import { writeFileSync } from 'node:fs';
import { speakLine, actingStyle, speakingTime, castVoices, NARRATOR_VOICE } from '../server/src/voice.js';
import { startClip, checkClip, clipSeconds } from '../server/src/video.js';

const env = {
  GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_PREMIUM_API_KEY: process.env.GEMINI_PREMIUM_API_KEY,
  TTS_GEMINI_MODELS: 'gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts', VIDEO_MODEL: 'gemini-omni-1.2-flash', VIDEO_RESOLUTION: '360p',
};
const key = env.GEMINI_PREMIUM_API_KEY || env.GEMINI_API_KEY;
const ask = async (prompt, type, data) => {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ inlineData: { mimeType: type, data: Buffer.from(data).toString('base64') } }, { text: prompt }] }] }),
  });
  const o = await r.json();
  return o.candidates?.[0]?.content?.parts?.map((p) => p.text).join('').trim() || JSON.stringify(o).slice(0, 200);
};

const cast = [
  { name: 'Clara', gender: 'female', role: 'Wedding Planner', look: '28 years old, sharp hazel eyes, tied-back chestnut hair, worn gray blazer over a black dress' },
  { name: 'Julian', gender: 'male', role: 'Groom', look: '30 years old, tall, neatly styled dark hair, blue eyes, tailored navy suit' },
];
const voices = castVoices(cast, 'lab');
const scene = {
  visual: 'The penthouse hallway under warm chandelier light. Julian has just stepped out of the elevator; Clara freezes, clutching her notepad, staring at him.',
  lines: [
    { who: 'Julian', text: 'It has been a long time, Clara.', how: 'soft, guarded, holding something back' },
    { who: 'Clara', text: 'Julian? You are the groom?', how: 'stunned, barely a whisper' },
  ],
};
let bad = 0;
const tests = [
  [null, { text: 'New York. Clara has twenty-four hours to save her agency.' }, 'English'],
  [cast[1], scene.lines[0], 'English'], [cast[0], scene.lines[1], 'English'],
  [cast[0], { text: '제발, 한 번만 더 기회를 주세요.', how: 'desperate, voice breaking' }, 'Korean'],
  [cast[1], { text: 'No quería perderte otra vez.', how: 'quiet regret' }, 'Spanish'],
];
await Promise.all(tests.map(async ([person, line, language], i) => {
  try {
    const a = await speakLine(env, { text: line.text, voice: person ? voices[cast.indexOf(person)] : NARRATOR_VOICE, style: actingStyle({ person, line, scene, language }) });
    const heard = await ask('Transcribe exactly every word spoken. Then on a new line rate 1-10 how human the acting sounds, with 6 words of reason.', 'audio/wav', a.data);
    console.log(`VOICE ${i} ${a.model} ${a.seconds.toFixed(1)}s (expected ~${speakingTime(line.text).toFixed(1)}s)\n   said: ${line.text}\n   heard: ${heard.replace(/\n+/g, ' | ')}`);
  } catch (err) { bad++; console.log(`VOICE ${i} FAILED: ${err.message}`); }
}));

if (process.env.VIDEO === '1') {
  const img = await fetch('https://storyverse-api.kayaswork.workers.dev/media/d-6eeeef7a37c44fdf800f/e1-s2.jpg');
  const picture = { type: 'image/jpeg', data: new Uint8Array(await img.arrayBuffer()) };
  try {
    const t0 = Date.now();
    const { job, seconds } = await startClip(env, { drama: { lang: 'en', cast }, scene, picture });
    console.log(`VIDEO started, ${seconds}s at 360p (expected ${clipSeconds(scene)}s)`);
    let r = { done: false };
    while (!r.done && Date.now() - t0 < 6 * 60000) { await new Promise((x) => setTimeout(x, 8000)); r = await checkClip(env, job); }
    if (!r.video) throw new Error(r.error || 'timed out');
    writeFileSync('clip.mp4', r.video.data);
    console.log(`VIDEO ready after ${Math.round((Date.now() - t0) / 1000)}s: ${r.video.type}, ${r.video.data.length} bytes`);
    console.log('VIDEO watched:', (await ask('Watch this clip. 1) Transcribe all speech with who says it. 2) Do lips match? 3) Rate realism 1-10 and list visible flaws. Short.', 'video/mp4', r.video.data)).replace(/\n+/g, ' | '));
  } catch (err) { bad++; console.log(`VIDEO FAILED: ${err.message}`); }
}
process.exit(bad ? 1 : 0);
