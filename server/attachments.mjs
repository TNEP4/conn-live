// Images the human shares are read, not just seen (dogfood #4, #18; contract v1.2 "Attached images are read").
// Each image goes to the voice as a picture (context, never a prompt to speak) and to a vision call that reads its
// text. Images dropped together form a batch; the questions a batch shows become the agenda when it is empty, else a
// one-click proposal in the chat. The director is told on the feed (VISION) what was found and what the room did.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as providers from './providers.mjs';

export const READABLE = /\.(png|jpe?g|webp|gif)$/i; // what the vision call accepts as is
const CONVERTIBLE = /\.(heic|heif|bmp|tiff?)$/i; // turned into JPEG first (macOS sips)
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
export const BATCH_MS = 8000;
/** agenda.add_items takes at most this many items per call */
export const ADD_MAX = 60;
const READ_MAX = 20e6;

// ---------- questions: the same question twice (overlapping screenshots, or already on the agenda) ----------
// content words only: forms repeat their scaffolding ("How did you ... for the client / the team"), so the small
// words must not make two different questions look alike
const STOP = new Set('a an and are as at be by can did do does for from had has have how i if in is it its me my of on or our so than that the their them then there these this to was we were what when where which who why will with would you your'.split(' '));
const words = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
export function sameQuestion(a, b) {
  const A = words(a); const B = words(b);
  if (!A.length || !B.length) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const ja = ` ${A.join(' ')} `; const jb = ` ${B.join(' ')} `;
  // one is the other with more around it (a screenshot cut a question short, or the agenda item adds a prefix)
  if ((A.length >= 3 && jb.includes(ja)) || (B.length >= 3 && ja.includes(jb))) return true;
  const sb = new Set(B); const sa = new Set(A); const inter = [...sa].filter((w) => sb.has(w)).length;
  return inter / Math.max(sa.size, sb.size) >= 0.8;
}
// in order, each question once, and only those not already in `existing`
export function freshQuestions(list, existing = []) {
  const out = [];
  for (const q of list) if (!out.some((x) => sameQuestion(x, q)) && !existing.some((x) => sameQuestion(x, q))) out.push(q);
  return out;
}

// B203 (17 Dec, Test 3, 08:52:42): a shot of the human's own composer was read as "a question not on the agenda yet", the very
// question he was sending with it; a shot of the chat proposed an answered question again. What the room chat already
// holds (the message an image rides with, a question asked or answered there, a proposal already made) is not new.
// -> the chat's lines as questions to compare with: each message whole, and each of its lines and sentences
// B248 (17 Dec, Test 5, 13:47:22): a screenshot of a private thread (img8) proposed its questions for the agenda again,
// though Claude had answered them there. `threads`: the private threads count too (the image dedupe); without it, the
// room chat only.
export function chatQuestions(messages = [], { threads = false } = {}) {
  const out = [];
  for (const m of messages) {
    if (!m || m.gone || (!threads && (m.private || (m.thread && m.thread !== 'room')))) continue;
    const text = String(m.text || '').replace(/\[attached:[^\]]*\]/gi, ' ').replace(/\*\*|__|`/g, '').replace(/(^|\s)@([\p{L}\p{N}_-]+)/gu, '$1$2').trim();
    if (!text) continue;
    out.push(text);
    for (const line of text.split(/\n+/)) {
      const l = line.replace(/^\s*(?:\d+[.)]|[-*])\s+/, '').trim();
      if (!l) continue;
      if (l !== text) out.push(l);
      const parts = l.split(/(?<=[?.!])\s+/).map((x) => x.trim()).filter(Boolean);
      if (parts.length > 1) out.push(...parts);
    }
  }
  return out;
}

// B203 review: the chat holds the same question only when it has the same words, its own question word included ("Who
// approved the Q3 marketing budget?" is not "What is the Q3 marketing budget?"): equal once punctuation, an @ and case are
// gone, or one inside the other as whole words when the shorter has four words or more (a screenshot cut it short)
const flatQ = (s) => ` ${String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
export function sameChatQuestion(q, c) {
  const a = flatQ(q); const b = flatQ(c);
  if (!a.trim() || !b.trim()) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.trim().split(' ').length >= 4 && long.includes(short);
}

// ---------- image bytes: a JPEG the size we need (macOS sips; elsewhere only what is already small enough) ----------
function sips(buf, ext, maxSide) {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-img-')); } catch { return resolve(null); }
    const src = path.join(dir, `in.${ext}`); const out = path.join(dir, 'out.jpg');
    const done = (v) => { fs.rm(dir, { recursive: true, force: true }, () => {}); resolve(v); };
    try { fs.writeFileSync(src, buf); } catch { return done(null); }
    execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '72', ...(maxSide ? ['-Z', String(maxSide)] : []), src, '--out', out], { timeout: 15000 }, (e) => {
      if (e) return done(null);
      try { done(fs.readFileSync(out)); } catch { done(null); }
    });
  });
}
const extOf = (name) => path.extname(name).slice(1).toLowerCase();

// the picture for the voice: PNG or JPEG (what the realtime API takes) no larger than max bytes, else null
export async function inlineImage(buf, name, max) {
  const ext = extOf(name);
  if (/^(png|jpe?g)$/.test(ext) && buf.length <= max) return { mime: MIME[ext], bytes: buf };
  for (const side of [1600, 1280, 1024, 768]) {
    const j = await sips(buf, ext, side);
    if (!j) return null;
    if (j.length <= max) return { mime: 'image/jpeg', bytes: j };
  }
  return null;
}
// the bytes for the vision call
async function readableImage(buf, name) {
  const ext = extOf(name);
  if (READABLE.test(name)) return buf.length <= READ_MAX ? { mime: MIME[ext], bytes: buf } : null;
  if (CONVERTIBLE.test(name)) { const j = await sips(buf, ext, 2048); return j ? { mime: 'image/jpeg', bytes: j } : null; }
  return null;
}

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function createReader(ctx) {
  const readings = new Map(); // attachment name -> reading
  const batches = new Set();
  let cur = null;
  const cfg = () => ctx.config.attachments || {};

  async function load() {
    for (const f of await ctx.store.list('attachments/.read')) {
      if (!f.endsWith('.json')) continue;
      try { const r = await ctx.store.readJson(`attachments/.read/${f}`); if (r?.name) readings.set(r.name, r); } catch { /* a broken record is skipped */ }
    }
  }

  const willRead = (name) => cfg().read !== false && (READABLE.test(name) || (CONVERTIBLE.test(name) && process.platform === 'darwin'));

  // an image was uploaded: read it in the background, as part of the current batch
  async function read(name, buf) {
    if (!willRead(name)) return false;
    const img = await readableImage(buf, name);
    if (!img) { ctx.bus.emit('system', 'VISION', `${name}: not read (too large or an unreadable format)`, { data: { name, failed: true } }); return false; }
    const now = ctx.now();
    const quiet = ctx.attachBatchMs ?? BATCH_MS; // tests shorten it
    if (!cur || cur.settled || now - cur.lastAt >= quiet) { cur = { names: [], pending: new Set(), lastAt: now, quiet: false, settled: false, timer: null }; batches.add(cur); }
    const b = cur;
    b.names.push(name); b.pending.add(name); b.lastAt = now;
    clearTimeout(b.timer);
    b.timer = setTimeout(() => { b.quiet = true; void settle(b); }, quiet);
    b.timer.unref?.();
    try {
      ctx.jobs.start({ task: `read the text in ${name}`, label: `reading ${name}`, by: ctx.humanId,
        work: async (signal) => {
          // the finished job stays in the job list: it must not keep the picture alive
          const bytes = img.bytes; img.bytes = null;
          const r = await providers.readImage({ bytes, mime: img.mime, model: cfg().model, signal });
          const rec = { name, at: new Date(ctx.now()).toISOString(), model: r.model, kind: r.kind, title: r.title, summary: r.summary, text: r.text, questions: r.questions, usage: r.usage || null };
          await ctx.store.writeJson(`attachments/.read/${name}.json`, rec);
          readings.set(name, rec);
          return describe(rec);
        },
        onDone: (j, ok) => { landed(name, ok, j.result); b.pending.delete(name); void settle(b); } });
    } catch (e) { // the job queue is full or the room ended
      ctx.bus.emit('system', 'VISION', `${name}: not read (${e.message})`, { data: { name, failed: true } });
      b.pending.delete(name); void settle(b);
      return false;
    }
    return true;
  }

  const describe = (r) => (r.questions?.length ? `${plural(r.questions.length, 'question')} (${r.questions.slice(0, 3).map((q) => clip(q, 40)).join('; ')}${r.questions.length > 3 ? '; ...' : ''})` : `${r.kind}: ${clip(r.summary || r.title, 120)}`);

  // one image's reading arrived: the voice gets the text as context, the director a VISION line
  function landed(name, ok, result) {
    if (!ctx.live()) return;
    const r = readings.get(name);
    if (!ok || !r) {
      ctx.bus.emit('system', 'VISION', `${name}: could not read it (${clip(result, 160)})`, { data: { name, failed: true, error: String(result || '').slice(0, 300) } });
      ctx.inject(ctx.sysItem(`[IMAGE READ ${name}] Its text could not be read (${clip(result, 120)}). If asked, say so; ${ctx.names.director} can look at it.`), 'no');
      return;
    }
    ctx.bus.emit('system', 'VISION', `${name} read: ${describe(r)}`, { data: { name, kind: r.kind, title: r.title, summary: r.summary, questions: r.questions, text: r.text, usage: r.usage } });
    const text = r.text ? `\nText (verbatim):\n${r.text.slice(0, 4000)}${r.text.length > 4000 ? '\n[...]' : ''}` : '';
    ctx.inject(ctx.sysItem(`[IMAGE READ ${name}] ${r.kind}: ${r.summary || r.title}${r.questions.length ? ` (${plural(r.questions.length, 'question')})` : ''}${text}\n(Context only: do not read it out or describe it unprompted; use it when asked or at the next seam.)`), 'no');
  }

  // a batch is done (quiet for 8 s and every reading in): its questions go to the agenda or are proposed
  async function settle(b) {
    if (b.settled || !b.quiet || b.pending.size) return;
    b.settled = true; batches.delete(b); clearTimeout(b.timer);
    if (!ctx.live()) return;
    const asked = b.names.flatMap((n) => readings.get(n)?.questions || []);
    if (!asked.length) return;
    const from = b.names.filter((n) => readings.get(n)?.questions?.length);
    const src = from.length > 2 ? `${from.slice(0, 2).join(', ')} and ${from.length - 2} more` : from.join(' and ');
    const mode = cfg().agenda || 'auto';
    const agenda = ctx.agenda.list();
    const onAgenda = freshQuestions(asked, agenda.map((i) => i.text));
    const said = chatQuestions(ctx.chatList?.() || [], { threads: true }); // B248: a private thread's answers count too
    const fresh = onAgenda.filter((q) => !said.some((c) => sameChatQuestion(q, c))); // B203: nor what the chat already has
    const inChat = onAgenda.length - fresh.length;
    const repeats = freshQuestions(asked).length;
    const found = `${plural(repeats, 'question')} in ${src}${asked.length > repeats ? ` (${asked.length - repeats} repeated across screenshots)` : ''}${inChat ? ` (${inChat} already in the chat)` : ''}`;
    const data = { names: b.names, questions: fresh, mode, ...(inChat ? { in_chat: inChat } : {}) };
    try {
      if (mode === 'off') ctx.bus.emit('system', 'VISION', `${found}; the agenda is untouched (attachments.agenda is off)`, { data });
      else if (!fresh.length) ctx.bus.emit('system', 'VISION', `${found}: all already ${inChat ? (inChat === repeats ? 'in the chat' : 'on the agenda or in the chat') : 'on the agenda'}`, { data });
      else if (mode === 'auto' && !agenda.length) {
        const r = await ctx.agenda.addItems({ items: fresh, fresh: true }, ctx.humanId);
        if (!r.added.length) { ctx.bus.emit('system', 'VISION', `${found}: all already on the agenda`, { data }); return; }
        const span = r.added.length > 1 ? `${r.added[0].id}-${r.added.at(-1).id}` : `${r.added[0].id}`;
        ctx.bus.emit('system', 'VISION', `${found} -> the agenda (items ${span}); refine the wording with agenda.set_item { item, text } (park a duplicate)`, { data: { ...data, agenda: r.added.map((x) => x.id) } });
      } else {
        const msg = proposal(fresh, src);
        ctx.bus.emit('system', 'VISION', `${found}: ${plural(fresh.length, 'question')} not on the agenda, proposed in the chat (one click to add, or agenda.add_items): ${fresh.map((q) => clip(q, 80)).join(' | ')}`, { data: { ...data, msg, proposal: true } });
        ctx.inject(ctx.sysItem(`[IMAGE QUESTIONS] ${src} ${fresh.length === 1 ? 'shows a question' : `shows ${fresh.length} questions`} not on the agenda yet:\n${fresh.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n${ctx.names.human} can add ${fresh.length === 1 ? 'it' : 'them'} with one click in the chat. Context only: mention it at the next seam if it matters, in one line.`), 'no');
      }
    } catch (e) { ctx.bus.emit('system', 'ERROR', `image questions: ${e.message}`); }
  }

  // the chat proposal: one button per question (up to 6) and "Add all"
  function proposal(fresh, src) {
    const actions = fresh.length <= 6 ? fresh.map((q, i) => ({ id: `q${i + 1}`, label: `Add ${fresh.length > 1 ? `#${i + 1}` : 'to agenda'}`, action: 'agenda.add_items', args: { items: [q] } })) : [];
    if (fresh.length > 1 && fresh.length <= ADD_MAX) actions.push({ id: 'all', label: `Add all ${fresh.length}`, action: 'agenda.add_items', args: { items: fresh } });
    else if (fresh.length > ADD_MAX) for (let i = 0; i < fresh.length; i += ADD_MAX) actions.push({ id: `all${i / ADD_MAX + 1}`, label: `Add ${i + 1}-${Math.min(i + ADD_MAX, fresh.length)}`, action: 'agenda.add_items', args: { items: fresh.slice(i, i + ADD_MAX) } });
    const text = `**${fresh.length === 1 ? 'A question' : `${fresh.length} questions`} from ${src}** ${fresh.length === 1 ? 'is' : 'are'} not on the agenda yet:\n\n${fresh.map((q, i) => `${i + 1}. ${q}`).join('\n')}`;
    return ctx.chatPost({ who: 'system', text, via: 'chat', actions });
  }

  // agenda.add_items from a proposal button: mark that button (and "Add all" once every question is in) done
  function markDone(messageId, actionId, by) {
    const all = ctx.chatList(); const m = all.find((x) => x.id === messageId);
    if (!m?.actions?.length) return null;
    const agenda = ctx.agenda.list().map((i) => i.text);
    const actions = m.actions.map((a) => (a.id === actionId || (a.args?.items || []).every((q) => agenda.some((t) => sameQuestion(q, t))) ? { ...a, done: true } : a));
    const msg = ctx.chatPost({ ...m, actions }, { persist: false });
    ctx.bus.emit(by, 'VISION', `${ctx.nameOf(by)} added from the chat proposal`, { data: { msg, done: actionId } });
    return msg;
  }

  // what the voice instructions list under "Attachments already shared"
  function line(name) {
    const r = readings.get(name);
    if (!r) return '';
    const qs = r.questions?.length ? ` Questions: ${r.questions.map((q, i) => `${i + 1}) ${clip(q, 200)}`).join(' ')}` : '';
    return clip(`${r.kind}: ${r.summary || r.title}.${qs}`, 1500);
  }

  const stop = () => { for (const b of batches) clearTimeout(b.timer); batches.clear(); };
  return { load, read, willRead, readings, line, markDone, stop, settle };
}
