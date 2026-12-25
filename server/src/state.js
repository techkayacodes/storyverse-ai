// Durable Objects: small pieces of storage that live on Cloudflare's free plan,
// with no database to set up.
import { DurableObject } from 'cloudflare:workers';

// One per user (and one per IP address, and one global counter): daily usage and
// a short-lived cache of whether the user is subscribed.
export class UserState extends DurableObject {
  // Take one story from today's allowance. Returns { ok, used, limit }.
  // `kind` keeps separate counters: 'used' for stories, 'msg' for chat messages.
  async consume(day, limit, kind = 'used') {
    const used = (await this.ctx.storage.get(`${kind}:${day}`)) || 0;
    if (used >= limit) return { ok: false, used, limit };
    await this.ctx.storage.put(`${kind}:${day}`, used + 1);
    return { ok: true, used: used + 1, limit };
  }

  // Extra stories earned today by watching rewarded ads.
  async bonus(day) {
    return (await this.ctx.storage.get(`bonus:${day}`)) || 0;
  }

  async adsWatched(day) {
    return (await this.ctx.storage.get(`ads:${day}`)) || 0;
  }

  // Record one watched ad. `txId` (from Google's verification callback) makes repeats harmless.
  async addAdReward(day, perAd, maxAds, txId) {
    if (txId) {
      if (await this.ctx.storage.get(`tx:${txId}`)) return { ok: true, duplicate: true };
      await this.ctx.storage.put(`tx:${txId}`, Date.now());
    }
    const ads = (await this.ctx.storage.get(`ads:${day}`)) || 0;
    if (ads >= maxAds) return { ok: false, ads };
    await this.ctx.storage.put(`ads:${day}`, ads + 1);
    await this.ctx.storage.put(`bonus:${day}`, ((await this.ctx.storage.get(`bonus:${day}`)) || 0) + perAd);
    return { ok: true, ads: ads + 1 };
  }

  // Give a story back when generation failed, so users aren't charged for errors.
  async refund(day, kind = 'used') {
    const used = (await this.ctx.storage.get(`${kind}:${day}`)) || 0;
    if (used > 0) await this.ctx.storage.put(`${kind}:${day}`, used - 1);
  }

  async used(day, kind = 'used') {
    return (await this.ctx.storage.get(`${kind}:${day}`)) || 0;
  }

  async getPremium(maxAgeMs) {
    const cached = await this.ctx.storage.get('premium');
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.value;
    return undefined;
  }

  async setPremium(value) {
    await this.ctx.storage.put('premium', { value, at: Date.now() });
  }

  // Account profile: name, username, birth year and preferences.
  async getProfile() {
    return (await this.ctx.storage.get('profile')) || null;
  }

  async setProfile(profile) {
    await this.ctx.storage.put('profile', profile);
  }

  // Used by the single "__usernames__" instance: username -> user ID, so names stay unique.
  async claimUsername(name, userId, previous) {
    const owner = await this.ctx.storage.get(`name:${name}`);
    if (owner && owner !== userId) return false;
    await this.ctx.storage.put(`name:${name}`, userId);
    if (previous && previous !== name && (await this.ctx.storage.get(`name:${previous}`)) === userId) await this.ctx.storage.delete(`name:${previous}`);
    return true;
  }

  async releaseUsername(name, userId) {
    if ((await this.ctx.storage.get(`name:${name}`)) === userId) await this.ctx.storage.delete(`name:${name}`);
  }

  async deleteProfile() {
    await this.ctx.storage.delete('profile');
  }

  async usernameOwner(name) {
    return (await this.ctx.storage.get(`name:${name}`)) || null;
  }

  // Used by the single "__reports__" instance to keep a moderation queue.
  async addReport(report) {
    const list = (await this.ctx.storage.get('reports')) || [];
    list.push(report);
    await this.ctx.storage.put('reports', list.slice(-1000));
  }

  async listReports() {
    return (await this.ctx.storage.get('reports')) || [];
  }

  // What this user made (stories, dramas, characters), so deleting an account can remove it all.
  async addOwned(id) {
    await this.ctx.storage.put(`owned:${id}`, Date.now());
  }

  async removeOwned(id) {
    await this.ctx.storage.delete(`owned:${id}`);
  }

  async listOwned() {
    return [...(await this.ctx.storage.list({ prefix: 'owned:' })).keys()].map((k) => k.slice(6));
  }

  // Likes: true when the like changed (so a double tap can't count twice).
  async setLike(id, on) {
    const had = !!(await this.ctx.storage.get(`like:${id}`));
    if (had === on) return false;
    if (on) await this.ctx.storage.put(`like:${id}`, 1); else await this.ctx.storage.delete(`like:${id}`);
    return true;
  }

  async likedOf(ids) {
    const out = [];
    for (const id of ids) if (await this.ctx.storage.get(`like:${id}`)) out.push(id);
    return out;
  }

  // ---- the single "__feed__" instance: the public community feed ----
  // item:<id> holds a summary of the story or drama; t:<time>:<id> keeps them in order.
  async feedAdd(item) {
    await this.ctx.storage.put(`item:${item.id}`, { ...item, likes: item.likes || 0, reports: [] });
    await this.ctx.storage.put(`t:${String(item.createdAt).padStart(15, '0')}:${item.id}`, item.id);
    // Keep the newest 5000.
    const old = await this.ctx.storage.list({ prefix: 't:', limit: 50 });
    const total = (await this.ctx.storage.get('count')) || 0;
    await this.ctx.storage.put('count', total + 1);
    if (total + 1 > 5000) {
      for (const [k, id] of old) { await this.ctx.storage.delete(k); await this.ctx.storage.delete(`item:${id}`); }
      await this.ctx.storage.put('count', total + 1 - old.size);
    }
  }

  async feedUpdate(id, patch) {
    const item = await this.ctx.storage.get(`item:${id}`);
    if (!item) return false;
    await this.ctx.storage.put(`item:${id}`, { ...item, ...patch });
    return true;
  }

  // Newest first. `before` is a createdAt timestamp for paging.
  async feedList({ limit = 60, before = 0, scan = 400 } = {}) {
    const opts = { prefix: 't:', reverse: true, limit: scan };
    if (before) opts.end = `t:${String(before).padStart(15, '0')}`;
    const ids = [...(await this.ctx.storage.list(opts)).values()];
    const items = [];
    for (const id of ids) {
      const item = await this.ctx.storage.get(`item:${id}`);
      if (item && !item.hidden) items.push(item);
    }
    return items;
  }

  async feedGet(id) {
    return (await this.ctx.storage.get(`item:${id}`)) || null;
  }

  async feedLike(id, delta) {
    const item = await this.ctx.storage.get(`item:${id}`);
    if (!item) return 0;
    item.likes = Math.max(0, (item.likes || 0) + delta);
    await this.ctx.storage.put(`item:${id}`, item);
    return item.likes;
  }

  // Hidden from the feed after `limit` different people report it, until a moderator looks.
  async feedReport(id, by, limit = 3) {
    const item = await this.ctx.storage.get(`item:${id}`);
    if (!item) return false;
    item.reports = [...new Set([...(item.reports || []), by])].slice(0, 50);
    if (item.reports.length >= limit) item.hidden = true;
    await this.ctx.storage.put(`item:${id}`, item);
    return !!item.hidden;
  }

  async feedRemove(id) {
    const item = await this.ctx.storage.get(`item:${id}`);
    if (!item) return false;
    await this.ctx.storage.delete(`item:${id}`);
    await this.ctx.storage.delete(`t:${String(item.createdAt).padStart(15, '0')}:${id}`);
    await this.ctx.storage.put('count', Math.max(0, ((await this.ctx.storage.get('count')) || 1) - 1));
    return true;
  }

  async feedRestore(id) {
    const item = await this.ctx.storage.get(`item:${id}`);
    if (!item) return false;
    item.hidden = false;
    item.reports = [];
    await this.ctx.storage.put(`item:${id}`, item);
    return true;
  }
}

// One per story: the story itself and its pictures and narration.
export class StoryStore extends DurableObject {
  async save(story, media) {
    await this.ctx.storage.put('story', story);
    for (const m of media) await this.ctx.storage.put(`media:${m.name}`, { type: m.type, data: m.data });
  }

  async getStory() {
    return this.ctx.storage.get('story');
  }

  async getMedia(name) {
    const item = await this.ctx.storage.get(`media:${name}`);
    if (!item?.chunks) return item;
    // Large files (videos) are stored in pieces, because one stored value can be 2 MB at most.
    const data = new Uint8Array(item.size);
    let at = 0;
    for (let i = 0; i < item.chunks; i++) {
      const part = await this.ctx.storage.get(`media:${name}#${i}`);
      if (!part) return undefined;
      data.set(part, at);
      at += part.length;
    }
    return { type: item.type, data };
  }

  async putLargeMedia(name, type, data) {
    const SIZE = 1_800_000;
    const chunks = Math.ceil(data.length / SIZE);
    for (let i = 0; i < chunks; i++) await this.ctx.storage.put(`media:${name}#${i}`, data.slice(i * SIZE, (i + 1) * SIZE));
    await this.ctx.storage.put(`media:${name}`, { type, size: data.length, chunks });
  }

  // Filming jobs for drama scenes. claimClip() returns true for the one request that may start it.
  async claimClip(key) {
    const job = await this.ctx.storage.get(`clip:${key}`);
    if (job && Date.now() - job.at < 15 * 60 * 1000) return { mine: false, job };
    const fresh = { at: Date.now(), id: null };
    await this.ctx.storage.put(`clip:${key}`, fresh);
    return { mine: true, job: fresh };
  }

  async setClipJob(key, id, by) {
    await this.ctx.storage.put(`clip:${key}`, { at: Date.now(), id, by });
  }

  async clearClip(key) {
    return this.ctx.storage.delete(`clip:${key}`);
  }

  async finishClip(ep, scene, url) {
    const d = await this.ctx.storage.get('story');
    const s = d?.episodes?.[ep - 1]?.scenes?.[scene];
    if (!s) return false;
    s.video = url;
    await this.ctx.storage.put('story', d);
    return true;
  }

  // Characters reuse this storage (their IDs start with "c-"): the character is kept as the
  // "story", plus the chat history and the user's chat settings.
  // Moving a guest's story or character into their new account.
  async transferOwner(from, to) {
    const item = await this.ctx.storage.get('story');
    if (!item || item.owner !== from) return false;
    item.owner = to;
    await this.ctx.storage.put('story', item);
    return true;
  }

  async getChat() {
    return (await this.ctx.storage.get('chat')) || { messages: [], persona: '', memory: '' };
  }

  async saveChat(chat) {
    chat.messages = chat.messages.slice(-200);
    await this.ctx.storage.put('chat', chat);
  }

  async putMedia(name, type, data) {
    await this.ctx.storage.put(`media:${name}`, { type, data });
  }

  async deleteAll() {
    await this.ctx.storage.deleteAll();
  }
}
