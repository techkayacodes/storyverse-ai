// Durable Objects: small pieces of storage that live on Cloudflare's free plan,
// with no database to set up.
import { DurableObject } from 'cloudflare:workers';

// One per user (and one per IP address, and one global counter): daily usage and
// a short-lived cache of whether the user is subscribed.
export class UserState extends DurableObject {
  // Take one story from today's allowance. Returns { ok, used, limit }.
  async consume(day, limit) {
    const used = (await this.ctx.storage.get(`used:${day}`)) || 0;
    if (used >= limit) return { ok: false, used, limit };
    await this.ctx.storage.put(`used:${day}`, used + 1);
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
  async refund(day) {
    const used = (await this.ctx.storage.get(`used:${day}`)) || 0;
    if (used > 0) await this.ctx.storage.put(`used:${day}`, used - 1);
  }

  async used(day) {
    return (await this.ctx.storage.get(`used:${day}`)) || 0;
  }

  async getPremium(maxAgeMs) {
    const cached = await this.ctx.storage.get('premium');
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.value;
    return undefined;
  }

  async setPremium(value) {
    await this.ctx.storage.put('premium', { value, at: Date.now() });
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
    return this.ctx.storage.get(`media:${name}`);
  }
}
