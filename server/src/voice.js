// Human-sounding voices: Gemini's speech models read each drama line in the character's own
// voice, and stories in a narrator's voice, in any of the app's languages.
// Each line is made once, the first time anyone plays it, and saved with the story or drama.
import { ProviderBusyError } from './ai.js';

// Gemini's prebuilt voices, grouped by how old and how they sound.
const VOICES = {
  female: { young: ['Leda', 'Aoede', 'Autonoe', 'Laomedeia'], adult: ['Kore', 'Despina', 'Callirrhoe', 'Achernar', 'Erinome', 'Pulcherrima'], older: ['Gacrux', 'Vindemiatrix'] },
  male: { young: ['Puck', 'Zubenelgenubi', 'Achird'], adult: ['Algieba', 'Orus', 'Umbriel', 'Enceladus', 'Iapetus', 'Fenrir'], older: ['Algenib', 'Alnilam', 'Rasalgethi'] },
  nonbinary: { young: ['Zephyr', 'Sadachbia'], adult: ['Zephyr', 'Sadachbia'], older: ['Sadaltager', 'Schedar'] },
};
export const NARRATOR_VOICE = 'Sulafat';

function ageGroup(look = '') {
  const n = Number(/\b(\d{2})[\s-]*(?:years?|yo\b|-year)/i.exec(look)?.[1] || /\b(?:age[d]?|in (?:his|her|their) (?:early|mid|late)?[\s-]*)\s*(\d{2})/i.exec(look)?.[1]);
  if (n) return n >= 50 ? 'older' : n <= 24 ? 'young' : 'adult';
  if (/elderly|grey|gray hair|silver hair|fifties|sixties|seventies|grand(mother|father)/i.test(look)) return 'older';
  return /teen|student|early twenties/i.test(look) ? 'young' : 'adult';
}

// A different voice for each cast member, suited to their age, the same every time.
export function castVoices(cast, seed = '') {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const used = new Set();
  return cast.map((c) => {
    const g = VOICES[c.gender] || VOICES.nonbinary;
    const all = [...g[ageGroup(c.look)], ...g.adult, ...g.young, ...g.older];
    const own = g[ageGroup(c.look)].length;
    const order = [...all.slice(0, own).map((_, i) => all[(h + i) % own]), ...all.slice(own)];
    const v = order.find((x) => !used.has(x)) || order[0];
    used.add(v);
    return v;
  });
}

// About how long a line takes to say, in seconds. Languages written without spaces are counted
// by character, the rest by word.
export function speakingTime(text) {
  const dense = (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
  const words = text.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return Math.max(0.8, dense / 5 + words / 2.4);
}

// Gemini returns raw 16-bit PCM at 24 kHz; wrap it in a WAV header so every player can play it.
function wav(pcm, rate = 24000) {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// One line of speech.
//   text   exactly what is said. The model speaks everything in it, so directions never go here.
//   style  how it's said: who is speaking, the situation, the feeling. Sent separately.
export async function speakLine(env, { text, voice, style }) {
  if (env.MOCK_AI) return { type: 'audio/wav', data: wav(new Uint8Array(4800)) };
  const key = env.GEMINI_PREMIUM_API_KEY || env.GEMINI_API_KEY;
  if (!key) throw new ProviderBusyError('no Gemini key');
  const models = String(env.TTS_GEMINI_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
  let last = null;
  for (const model of models) {
    // A clip far longer than the line means something else was spoken (such as the directions):
    // try once more without them, and never save such a clip.
    for (const withStyle of [true, false]) {
      try {
        const clip = await synthesize(key, model, { text, voice, style: withStyle ? style : '' });
        const limit = speakingTime(text) * 2.2 + 3;
        if (clip.seconds <= limit) return { type: 'audio/wav', data: clip.data, seconds: clip.seconds, model };
        last = new Error(`${model}: ${clip.seconds.toFixed(1)}s of speech for a ${speakingTime(text).toFixed(1)}s line`);
      } catch (err) { last = err; break; }
    }
  }
  throw new ProviderBusyError(String(last?.message || last || 'voice failed').slice(0, 300));
}

async function synthesize(key, model, { text, voice, style }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text, ...(style ? { speechMetadata: { style } } : {}) }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`${model} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) throw new Error(`${model}: no audio`);
  const pcm = b64(part.inlineData.data);
  if (pcm[0] === 0x52 && pcm[1] === 0x49 && pcm[2] === 0x46) return { data: pcm, seconds: (pcm.length - 44) / 48000 }; // already a WAV
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1]) || 24000;
  return { data: wav(pcm, rate), seconds: pcm.length / 2 / rate };
}

// How a drama line should be performed.
export function actingStyle({ person, line, scene, language }) {
  if (!person) return `Warm, low-key storyteller, like the opening voice-over of a prestige TV drama. Native ${language} speaker. Slow and measured, letting each sentence land, with a natural pause between sentences.`;
  return [
    `Character: ${person.name}${person.look ? `, ${person.look.split(',').slice(0, 2).join(',')}` : ''}. Native ${language} speaker.`,
    scene?.visual ? `Situation: ${scene.visual.slice(0, 220)}` : '',
    `Performance: ${line.how || 'honest and in the moment'}. Close-up film acting: talking to the person in front of them, natural rhythm and breath, real feeling, never an announcer.`,
  ].filter(Boolean).join('\n');
}
