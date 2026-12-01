// Sample AI dramas shown before the community has made any, so the feature is never empty.
// The ones made with the real AI (scripts/make-samples.mjs) come first; the two hand-written ones
// below use the app's own art and are only shown until there are enough real ones.
import { GENERATED } from './samples-gen.js';

function drama(d) {
  return { kind: 'drama', likes: 0, episodesTotal: d.plan.length, episodesMade: d.episodes.length, ...d,
    scenes: d.episodes[0].scenes.map((s) => ({ text: s.lines.map((l) => l.text).join(' '), image: s.image })) };
}

const HANDWRITTEN = [
  drama({
    id: 'drama-tidewater', lang: 'en', genre: 'romance', style: 'cinematic', romance: 'mf', author: 'Storyverse',
    title: 'The Heir Who Worked the Night Shift', titleEn: 'The Heir Who Worked the Night Shift',
    logline: 'A hotel night clerk discovers the quiet new porter is the owner\'s missing son, hiding from the family that wants him to marry for money.',
    cast: [
      { name: 'Nora', gender: 'female', role: 'night clerk', look: '' },
      { name: 'Elias', gender: 'male', role: 'the hidden heir', look: '' },
      { name: 'Mrs. Vale', gender: 'female', role: 'the owner', look: '' },
    ],
    plan: ['The New Porter', 'The Ring in the Lost and Found', 'Room 1407', 'The Engagement Party', 'Checkout', 'Morning Shift'].map((title) => ({ title })),
    episodes: [
      { n: 1, title: 'The New Porter', scenes: [
        { lines: [{ who: 'Narrator', text: '3 a.m. at the Tidewater Hotel. Nothing ever happens on Nora\'s shift.' }, { who: 'Nora', text: 'You\'re new. Nobody chooses the night shift unless they\'re hiding from something.' }] },
        { lines: [{ who: 'Elias', text: 'Maybe I just like the quiet.' }, { who: 'Nora', text: 'Then why did you flinch when the owner\'s car pulled up?' }] },
        { lines: [{ who: 'Mrs. Vale', text: 'Has anyone seen this man? My son. He walked out of his own engagement.' }, { who: 'Narrator', text: 'She holds up a photo. It\'s Elias.' }] },
        { lines: [{ who: 'Nora', text: 'No, Mrs. Vale. Never seen him.' }, { who: 'Elias', text: '…Why did you lie for me?' }, { who: 'Nora', text: 'Ask me again when you tell me the truth.' }] },
      ] },
      { n: 2, title: 'The Ring in the Lost and Found', scenes: [
        { lines: [{ who: 'Narrator', text: 'The next night, a diamond ring appears in the lost-and-found box, with Nora\'s name on the tag.' }] },
        { lines: [{ who: 'Nora', text: 'Is this a joke? This ring costs more than this building.' }, { who: 'Elias', text: 'It\'s the ring I was supposed to give someone I\'d never met.' }] },
        { lines: [{ who: 'Elias', text: 'I don\'t want it. I want one honest thing in my life.' }, { who: 'Nora', text: 'Then start with your name. Your real one.' }] },
        { lines: [{ who: 'Mrs. Vale', text: 'Elias. I know you\'re here. Room 1407. Tomorrow. Or she loses her job.' }, { who: 'Narrator', text: 'The phone goes dead.' }] },
      ] },
    ],
  }),
  drama({
    id: 'drama-cartas', lang: 'es', genre: 'mystery', style: 'cinematic', romance: 'any', author: 'Storyverse',
    title: 'Cartas desde el Faro', titleEn: 'Letters from the Lighthouse',
    logline: 'Una cartera de pueblo empieza a recibir cartas fechadas dentro de veinte años, escritas con su propia letra.',
    loglineEn: 'A village postwoman starts receiving letters dated twenty years in the future, written in her own handwriting.',
    cast: [
      { name: 'Inés', gender: 'female', role: 'postwoman', look: '' },
      { name: 'Mateo', gender: 'male', role: 'lighthouse keeper', look: '' },
    ],
    plan: ['La primera carta', 'El farero', 'Lo que no debía pasar', 'La tormenta', 'Veinte años', 'La última carta'].map((title) => ({ title })),
    episodes: [
      { n: 1, title: 'La primera carta', scenes: [
        { lines: [{ who: 'Narrator', text: 'En el saco del correo hay una carta sin sello, dirigida a Inés.', en: 'In the mail sack there is a letter with no stamp, addressed to Inés.' }] },
        { lines: [{ who: 'Inés', text: 'Esta es mi letra… y está fechada en 2046.', en: 'This is my handwriting… and it\'s dated 2046.' }] },
        { lines: [{ who: 'Narrator', text: '«No subas al faro el martes. Pase lo que pase, no subas.»', en: '"Don\'t go up to the lighthouse on Tuesday. Whatever happens, don\'t go up."' }] },
        { lines: [{ who: 'Mateo', text: 'Inés, ¿puedes traer el correo al faro el martes? Tengo algo que contarte.', en: 'Inés, can you bring the mail to the lighthouse on Tuesday? I have something to tell you.' }, { who: 'Inés', text: '…Claro, Mateo.', en: '…Of course, Mateo.' }] },
      ] },
    ],
  }),
];

export const SAMPLE_DRAMAS = [...GENERATED.dramas.map(drama), ...HANDWRITTEN.filter((h) => !GENERATED.dramas.some((g) => g.lang === h.lang))];
