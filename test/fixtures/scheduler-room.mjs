// The app's real speech scheduler (app/src/lib/voice/scheduler.ts) in Node: the browser around it (audio element, store,
// captions, API) is stubbed, the voice session is a fake that records what it is sent, and the clock is the test's.
// FERMI_VOICE_SRC points it at another copy of app/src/lib/voice (an older one, to see a test fail on it).
import { mock } from 'node:test';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = process.env.FERMI_VOICE_SRC || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../app/src/lib/voice');
const STUB = {
  '../api': 'export const api = globalThis.__room.api;',
  '../audio': 'const r = globalThis.__room; export const directorAudio = r.clipEl; export const voiceAudio = () => r.voiceEl; export const routeDirectorAudio = () => {}; export const duckClip = (g, s = 0) => { r.clipEl.duck = g; (r.ducks ||= []).push({ g, s, at: Date.now() }); }; export const micDb = () => r.db; export const forgetVoice = () => {}; export const analyseStream = () => {};',
  '../clip-level': 'export const measureClip = async () => null; export const applyClipGain = () => {}; export const clipPauses = () => globalThis.__room.pauses; export const wholeClip = async (u) => `copy:${u}`;',
  '../roster': 'const r = globalThis.__room; export const getIds = () => ({ human: "human", host: "voice", director: "director", voices: [] }); export const nameOf = (id) => r.names[id] || id; export const participantConfig = (c, id) => c.participants.find((p) => p.id === id) || {};',
  '../store': 'const r = globalThis.__room; export const getState = () => r.state; export const setState = (p) => { Object.assign(r.state, typeof p === "function" ? p(r.state) : p); r.subs.forEach((f) => f()); }; export const subscribe = (f) => { r.subs.push(f); return () => {}; }; export const captionTurn = () => {};',
  '../toast': 'export const showToast = (t) => globalThis.__room.toasts.push(t);',
  '../view': 'export const endPause = () => {};',
  './captions': 'const r = globalThis.__room; export const listening = () => r.listening; export const connected = () => r.connected ?? r.listening; export const heard = () => r.heard; export const finishSentence = () => { r.finishes += 1; }; export const saidSince = () => r.said; export const currentText = () => r.heard.text;',
};
registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.includes('/voice/') && STUB[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUB[spec])}`, shortCircuit: true };
    if (ctx.parentURL?.includes('/voice/') && /^\.\/\w+$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});

const clock = { now: 1_000_000 };
mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: clock.now });
Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true });
const r = (globalThis.__room = { state: { view: {}, config: {} }, subs: [], names: { voice: 'Conn', director: 'Claude', fable: 'Alpha', human: 'Nic' }, api: { rt: async () => {}, tool: async (name) => { r.tools.push(name); return { output: { ok: true } }; } },
  clipEl: { currentTime: 0, duration: 20, paused: false, play: async () => {}, pause() { this.pausedAt = Date.now(); } }, voiceEl: { muted: false } });
const sched = await import(pathToFileURL(path.join(SRC, 'scheduler.ts')).href);
const { ResponseTrack } = await import(pathToFileURL(path.join(SRC, 'logic.ts')).href);
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((res) => setImmediate(res)); };

/** A fresh room with a live host. */
export function room({ patienceMs = 800 } = {}) {
  Object.assign(r, { db: -80, pauses: [], toasts: [], tools: [], listening: true, connected: undefined, heard: { text: '', lastWordAt: 0, finished: false }, said: '', finishes: 0 });
  Object.assign(r.clipEl, { currentTime: 0, onplaying: null, onended: null, pausedAt: null, duck: 1 }); r.ducks = []; // B223: when it was paused, its duck
  r.voiceEl.muted = false;
  r.holdWorks = true; // B163 review: false stands for a browser with no jitterBufferTarget
  r.state = { room: 'active', control: 'mine', view: {}, held: false, muted: false, humanTalking: false, quiet: false, walkthrough: null, tasks: [], turns: [], config: { participants: [{ id: 'human', name: 'Nic' }, { id: 'voice', name: 'Conn' }, { id: 'director', name: 'Claude' }, { id: 'fable', name: 'Alpha', aliases: ['Alpha agent'] }] } };
  sched.reset();
  r.clipEl.pausedAt = null; // (reset pauses the element: a fresh room starts with nothing paused yet)
  const sent = []; const reports = []; const fates = []; const holds = []; // holds: the opener hold's jitter targets (B143)
  let n = 0; let resp = 0;
  const s = { id: 'voice', host: true, thin: false, open: true, responding: false, playing: false, transcript: '', interrupted: false, autoResponse: true, patienceMs, toolBatches: 0,
    turnDetection: { type: 'semantic_vad', interrupt_response: true }, resp: new ResponseTrack(), injecting: false, get tools() { return this.toolBatches > 0; },
    send: (ev) => sent.push(ev), createResponse() { this.resp.requested(`rc${++n}`); sent.push({ type: 'response.create' }); }, cancelResponse() { const ev = this.resp.cancel(); if (ev) sent.push(ev); return !!ev; },
    inject: async (key, item) => { sent.push({ type: 'inject', key, text: item.content?.[0]?.text ?? '' }); return 'ok'; }, setAutoResponse(on) { this.autoResponse = on; }, close() {}, holdApplied: false, hold(ms) { holds.push(ms); this.holdApplied = ms !== null && r.holdWorks !== false; } };
  sched.setReporter((_s, ev) => reports.push(ev));
  sched.setClipSink((ev) => fates.push(ev));
  sched.register(s);
  const self = {
    s, sent, reports, fates, holds, r, sched,
    ev: (type, o = {}) => { // as session.ts does before the scheduler sees an event
      if (type === 'response.created') s.resp.created(o.response.id, Date.now());
      if (type === 'response.output_item.added' && o.item?.type === 'function_call') s.resp.output('tool');
      if (type === 'output_audio_buffer.started') s.resp.output('audio');
      if (type === 'response.done') s.resp.done(o.response?.id);
      sched.onEvent(s, { type, ...o });
    },
    async pass(ms) { for (let t = 0; t < ms; t += 50) { mock.timers.tick(50); await flush(); } },
    words: (text, finished = /[.?!]$/.test(text)) => { r.heard = { text, lastWordAt: Date.now(), finished }; },
    start: (id) => { r.heard = { text: '', lastWordAt: 0, finished: false }; self.ev('input_audio_buffer.speech_started', { item_id: id }); },
    stop: (id) => self.ev('input_audio_buffer.speech_stopped', { item_id: id }),
    creates: () => sent.filter((e) => e.type === 'response.create').length,
    /** the provider starts the reply the app asked for */
    reply: (text = '', id = `resp${++resp}`) => { self.ev('response.created', { response: { id } }); if (text) self.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: text }); return id; },
    async clip(url, text, who = 'director', opts = {}) { sched.enqueueClip(url, url, text, who, opts); await flush(); }, // opts.step (S21): a walkthrough's own line
    async clipStarts() { r.clipEl.onplaying?.(); await flush(); },
  };
  return self;
}
