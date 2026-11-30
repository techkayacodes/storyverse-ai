// Turn a story into a real video file (and save single pictures), entirely on the device.
//
// The story plays into a hidden 720x1280 canvas (pictures with slow zoom, cross-fades,
// captions burned in, server narration mixed in when the scene has it) while MediaRecorder
// records it. Recording happens in real time, so a 20-second story takes about 20 seconds.
// Free to run: no video service involved.
import { isNative, platform } from './platform.js';

const W = 720;
const H = 1280;
const FADE = 0.6; // seconds of cross-fade between scenes

export function canRecordVideo() {
  return typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream && !!pickMime();
}

function pickMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

// Wrap text to lines that fit `maxWidth`. Languages written without spaces (Chinese,
// Japanese) are wrapped by character.
function wrap(ctx, text, maxWidth) {
  const spaced = /\s/.test(text.trim());
  const units = spaced ? text.split(/(\s+)/) : Array.from(text);
  const lines = [];
  let line = '';
  for (const u of units) {
    const next = line + u;
    if (ctx.measureText(next).width > maxWidth && line.trim()) { lines.push(line.trim()); line = u.trimStart(); }
    else line = next;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

function drawCaption(ctx, text, dir, alpha) {
  if (!text) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, H * 0.55, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.75)');
  g.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = g;
  ctx.fillRect(0, H * 0.55, W, H * 0.45);
  ctx.font = '600 40px system-ui, -apple-system, "Segoe UI", "Noto Sans", sans-serif';
  ctx.direction = dir;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.7)';
  ctx.shadowBlur = 10;
  const lines = wrap(ctx, text, W - 96).slice(0, 6);
  const lh = 54;
  let y = H - 120 - (lines.length - 1) * lh;
  for (const l of lines) { ctx.fillText(l, W / 2, y); y += lh; }
  ctx.restore();
}

function drawWatermark(ctx) {
  ctx.save();
  ctx.font = '700 26px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = '#fff';
  ctx.fillText('✦ Storyverse', W / 2, 64);
  ctx.restore();
}

// painters[i](ctx, w, h, t) draws scene i at time t (seconds into the scene).
// Returns a Blob. onProgress(0..1) is called while recording.
export async function recordStory({ story, painters, durations, dir, onProgress }) {
  const mime = pickMime();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(30);

  // Narration: decode the server's audio files and schedule them on a shared clock.
  let audioCtx = null;
  const buffers = [];
  if (story.scenes.some((s) => s.audio)) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = audioCtx.createMediaStreamDestination();
      await Promise.all(story.scenes.map(async (s, i) => {
        if (!s.audio) return;
        try {
          const res = await fetch(s.audio);
          buffers[i] = await audioCtx.decodeAudioData(await res.arrayBuffer());
        } catch { /* skip this scene's audio */ }
      }));
      dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
      buffers.dest = dest;
    } catch { audioCtx = null; }
  }

  // Scenes with narration last at least as long as their audio.
  const lengths = durations.map((d, i) => Math.max(d, (buffers[i]?.duration || 0) + 0.8));
  const starts = lengths.reduce((acc, d, i) => { acc.push(i ? acc[i - 1] + lengths[i - 1] : 0); return acc; }, []);
  const total = starts[starts.length - 1] + lengths[lengths.length - 1];

  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { rec.onstop = resolve; });

  if (audioCtx) {
    await audioCtx.resume();
    const t0 = audioCtx.currentTime + 0.15;
    buffers.forEach((buf, i) => {
      if (!buf) return;
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(buffers.dest);
      src.start(t0 + starts[i] + 0.3);
    });
  }

  rec.start(250);
  const begin = performance.now();
  await new Promise((resolve) => {
    function frame() {
      const t = (performance.now() - begin) / 1000;
      if (t >= total) { resolve(); return; }
      let i = starts.findIndex((s, k) => t >= s && t < s + lengths[k]);
      if (i < 0) i = lengths.length - 1;
      const local = t - starts[i];
      painters[i](ctx, W, H, local);
      // Cross-fade from the previous scene.
      if (i > 0 && local < FADE) {
        ctx.save();
        ctx.globalAlpha = 1 - local / FADE;
        painters[i - 1](ctx, W, H, lengths[i - 1] + local);
        ctx.restore();
      }
      const capAlpha = Math.min(1, local / 0.5, (lengths[i] - local) / 0.4);
      drawCaption(ctx, story.scenes[i].text, dir, Math.max(0, capAlpha));
      drawWatermark(ctx);
      onProgress?.(t / total);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  rec.stop();
  await done;
  stream.getTracks().forEach((tr) => tr.stop());
  if (audioCtx) audioCtx.close().catch(() => {});
  return new Blob(chunks, { type: mime.split(';')[0] });
}

const safeName = (s) => (s || 'storyverse').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60);

export function fileNameFor(story, ext, suffix = '') {
  return `${safeName(story.titleEn || story.title)}${suffix ? '-' + suffix : ''}.${ext}`;
}

// Save a file: a download on the web and desktop; the share sheet on phones
// (so people can save to their gallery or send it to a chat app).
export async function saveBlob(blob, name) {
  if (isNative) {
    const Filesystem = window.Capacitor.registerPlugin('Filesystem');
    const Share = window.Capacitor.registerPlugin('Share');
    const data = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
    const { uri } = await Filesystem.writeFile({ path: name, data, directory: 'CACHE' });
    await Share.share({ title: name, files: [uri] });
    return 'shared';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return platform === 'desktop' ? 'saved' : 'downloaded';
}

// The current scene as a picture: the AI image when there is one, otherwise a rendered frame.
export async function pictureBlob(scene, painter) {
  if (scene.image) {
    try {
      const res = await fetch(scene.image);
      if (res.ok) return await res.blob();
    } catch { /* fall back to rendering */ }
  }
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1920;
  painter(c.getContext('2d'), c.width, c.height, 0.5);
  return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
}
