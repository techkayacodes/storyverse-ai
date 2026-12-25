// Drama scenes as real video. Google's Gemini Omni model takes a scene's picture as the opening
// frame and films it: the characters move, act and say their lines, lips and sound included.
// A clip takes a minute or two, so it's made in the background: startClip() returns a job ID and
// checkClip() is asked every few seconds until the video is ready.
// It costs about $0.07 per second at 720p and needs billing on the Gemini project.
import { ProviderBusyError, languageName } from './ai.js';
import { speakingTime } from './voice.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const keyOf = (env) => env.GEMINI_PREMIUM_API_KEY || env.GEMINI_API_KEY;
export const videoReady = (env) => !!(env.MOCK_AI || (env.VIDEO_MODEL && keyOf(env)));

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Clips can be 3 to 15 seconds: long enough to say every line, with room to breathe.
export function clipSeconds(scene) {
  const speech = scene.lines.reduce((t, l) => t + speakingTime(l.text) + 0.5, 0);
  return Math.min(15, Math.max(5, Math.ceil(speech + 1)));
}

export function clipPrompt(drama, scene) {
  const language = languageName(drama.lang);
  const people = drama.cast.filter((c) => scene.visual.includes(c.name) || scene.lines.some((l) => l.who === c.name));
  const lines = scene.lines.map((l) => {
    const how = l.how ? ` (${l.how})` : '';
    return people.some((c) => c.name === l.who) ? `${l.who}${how} says: "${l.text}"` : `A warm off-screen narrator, not visible, says: "${l.text}"`;
  });
  return `Use the image as the opening frame and continue it as one unbroken shot from a realistic, high-end television drama.
Scene: ${scene.visual}
${people.length ? `People: ${people.map((c) => `${c.name} is ${c.gender === 'male' ? 'the man' : c.gender === 'female' ? 'the woman' : 'the person'} with this look: ${c.look}`).join('; ')}. Keep every face, hairstyle and outfit exactly as in the image.` : ''}
Spoken dialogue in ${language}, in this order, word for word, each line by the named person with matching lip movement, one at a time:
${lines.join('\n')}
Acting: subtle and believable, natural blinking, breathing and small gestures; listeners react. They look at each other, never at the camera.
Camera: slow, gentle handheld push-in. Natural room sound, no music.
No on-screen text, no captions, no subtitles, no logos.`;
}

export async function startClip(env, { drama, scene, picture }) {
  if (env.MOCK_AI) return { job: 'mock', seconds: 5 };
  const seconds = clipSeconds(scene);
  const res = await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keyOf(env) },
    body: JSON.stringify({
      model: env.VIDEO_MODEL,
      input: [
        { type: 'image', data: toBase64(picture.data), mime_type: picture.type || 'image/jpeg' },
        { type: 'text', text: clipPrompt(drama, scene) },
      ],
      response_format: { type: 'video', aspect_ratio: '9:16', duration: `${seconds}s`, resolution: env.VIDEO_RESOLUTION || '720p' },
      background: true,
      store: true,
    }),
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new ProviderBusyError(`video ${res.status}: ${text.slice(0, 300)}`);
    // No billing on the key: nothing to retry.
    if (res.status === 403 || res.status === 429 || /billing|quota/i.test(text)) err.code = 'video_unavailable';
    throw err;
  }
  const id = JSON.parse(text).id;
  if (!id) throw new Error('video job had no id');
  return { job: id, seconds };
}

// { done: false } | { done: true, video: { type, data } } | { done: true, error }
export async function checkClip(env, job) {
  if (env.MOCK_AI) return { done: true, video: { type: 'video/mp4', data: new Uint8Array(3_500_000).fill(7) } };
  const headers = { 'x-goog-api-key': keyOf(env) };
  const res = await fetch(`${API}/interactions/${encodeURIComponent(job)}`, { headers, signal: AbortSignal.timeout(60000) });
  if (res.status === 429 || res.status >= 500) return { done: false };
  if (!res.ok) return { done: true, error: `video ${res.status}: ${(await res.text()).slice(0, 200)}` };
  const out = await res.json();
  if (['in_progress', 'queued', 'pending'].includes(out.status)) return { done: false };
  const parts = (out.steps || out.outputs || []).flatMap((s) => s.content || [s]);
  const part = parts.findLast((p) => p.type === 'video' && (p.data || p.uri));
  if (!part) return { done: true, error: `no video (${out.status || 'unknown'}) ${JSON.stringify(out.error || parts.find((p) => p.type === 'text')?.text || '').slice(0, 200)}` };
  if (part.data) return { done: true, video: { type: part.mime_type || 'video/mp4', data: Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0)) } };
  // Only ever send the key to Google.
  if (new URL(part.uri).hostname !== 'generativelanguage.googleapis.com') return { done: true, error: 'unexpected video address' };
  const file = await fetch(part.uri, { headers });
  if (!file.ok) return { done: true, error: `video download ${file.status}` };
  return { done: true, video: { type: part.mime_type || 'video/mp4', data: new Uint8Array(await file.arrayBuffer()) } };
}
