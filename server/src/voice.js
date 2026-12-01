// Human-sounding voices: Gemini's speech models read each drama line in the character's own
// voice, and stories in a narrator's voice, in any of the app's languages.
// Each line is made once, the first time anyone plays it, and saved with the story or drama.
import { ProviderBusyError } from './ai.js';

// Gemini's prebuilt voices, split by how they sound.
const FEMALE = ['Kore', 'Aoede', 'Leda', 'Despina', 'Callirrhoe', 'Erinome', 'Laomedeia', 'Achernar', 'Pulcherrima', 'Vindemiatrix', 'Autonoe', 'Gacrux'];
const MALE = ['Puck', 'Fenrir', 'Orus', 'Iapetus', 'Algieba', 'Enceladus', 'Umbriel', 'Achird', 'Algenib', 'Alnilam', 'Rasalgethi', 'Schedar'];
const NEUTRAL = ['Zephyr', 'Sadachbia', 'Sulafat'];
export const NARRATOR_VOICE = 'Charon';

// A different voice for each cast member, the same every time (picked from the drama's ID).
export function castVoices(cast, seed = '') {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const used = { female: 0, male: 0, nonbinary: 0 };
  return cast.map((c) => {
    const list = c.gender === 'female' ? FEMALE : c.gender === 'male' ? MALE : NEUTRAL;
    const k = used[c.gender in used ? c.gender : 'nonbinary']++;
    return list[(h + k * 5) % list.length];
  });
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

// One line of speech. `direction` says how to say it ("like an actor in a TV drama").
export async function speakLine(env, { text, voice, direction }) {
  if (env.MOCK_AI) return { type: 'audio/wav', data: wav(new Uint8Array(4800)) };
  const key = env.GEMINI_PREMIUM_API_KEY || env.GEMINI_API_KEY;
  if (!key) throw new ProviderBusyError('no Gemini key');
  const models = String(env.TTS_GEMINI_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
  let last = null;
  for (const model of models) {
    let res;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${direction}: ${text}` }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) { last = err; continue; }
    if (!res.ok) { last = new Error(`${model} ${res.status}: ${(await res.text()).slice(0, 200)}`); continue; }
    const data = await res.json();
    const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part) { last = new Error(`${model}: no audio`); continue; }
    const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1]) || 24000;
    return { type: 'audio/wav', data: wav(b64(part.inlineData.data), rate) };
  }
  throw new ProviderBusyError(String(last?.message || last || 'voice failed').slice(0, 300));
}
