// B66: a spoken line is heard while the speech provider is still making it. Neon's 20 s answer used to wait about 3 s
// for its whole mp3; now the line is issued on the first bytes and GET /audio/<name> streams the clip as it grows.
// One clip keeps one url and one fate (the floor, the walkthrough and the record all count on it): nothing is split, and
// audio/<name> is still written once, whole, so a file in audio/ is always a complete line.
//
// A clip is `growing` until its last byte is written, then it is only a file. `broken`: the provider failed (or the room
// ended) partway. Whoever was playing it hears it stop (an `error`, so the app reports `cut`), and its url is a 404 from
// then on: a line that was still waiting is never started just to break off.
import { err } from './store.mjs';

export const clipName = () => `say-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.mp3`;
const nameOf = (url) => String(url || '').replace(/^\/?audio\//, '');
const at = (ctx, url) => ctx.clips?.get(nameOf(url)) || null;
/** The clip behind a url (or a name) while its audio is still coming in; null once it is a file. */
export const growing = (ctx, url) => { const c = at(ctx, url); return c && !c.broken ? c : null; };
/** Why a clip broke off (its error), or null. */
export const brokenClip = (ctx, url) => at(ctx, url)?.broken || null;

/** Start a clip: `render(add)` makes it, calling add(bytes) for each piece as it arrives.
 *  -> { url, first (its first bytes are in), whole (audio/<name> is written; rejects when it broke) } */
export function startClip(ctx, name, render) {
  const clips = (ctx.clips ??= new Map());
  const clip = { url: `/audio/${name}`, names: [name], chunks: [], followers: new Set(), complete: false, broken: null };
  const tell = () => { for (const f of [...clip.followers]) f(); };
  let heard; const first = new Promise((r) => { heard = r; });
  clips.set(name, clip);
  clip.whole = (async () => {
    try {
      await render((bytes) => { if (!bytes?.length) return; clip.chunks.push(Buffer.from(bytes)); heard(); tell(); });
      clip.complete = true; tell();
      const bytes = Buffer.concat(clip.chunks);
      for (let i = 0; i < clip.names.length; i++) await ctx.store.write(`audio/${clip.names[i]}`, bytes); // a copy may join meanwhile
      for (const n of clip.names) if (clips.get(n) === clip) clips.delete(n);
      return clip.url;
    } catch (e) { clip.broken = e; clip.chunks = []; tell(); throw e; }
  })();
  clip.whole.catch(() => {}); // told through `broken`; whoever needs the whole clip awaits it
  clip.first = Promise.race([first, clip.whole]).then(() => clip.url);
  clip.first.catch(() => {});
  return clip;
}

/** The same audio under a fresh url, whether it is a file already or still growing. */
export async function copyClip(ctx, url) {
  const name = clipName();
  const c = at(ctx, url);
  if (c?.broken) throw err(502, `that clip broke off: ${c.broken.message}`);
  if (c) { c.names.push(name); ctx.clips.set(name, c); } else await ctx.store.write(`audio/${name}`, await ctx.store.read(`audio/${nameOf(url)}`));
  return `/audio/${name}`;
}

/** Send a growing clip: what is there now, then each piece as it lands. Every reader starts at the first byte, so two
 *  tabs, the loudness meter beside the player, or a client that reconnects mid-clip all get the same whole clip. */
export function followClip(clip, res) {
  let i = 0;
  const off = () => clip.followers.delete(pump);
  function pump() {
    if (clip.broken) { off(); res.destroy(); return; } // an unfinished response: the player errors, it never "ends"
    while (i < clip.chunks.length) res.write(clip.chunks[i++]);
    if (clip.complete) { off(); res.end(); }
  }
  clip.followers.add(pump); res.on('close', off);
  pump();
}
