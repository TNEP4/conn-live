// The app's whole voice stack in Node: index.ts, scheduler.ts, turn.ts, session.ts and captions.ts as they are, over fake
// peer connections. The test plays the two providers (the voice session's events, the captions session's words) and
// reads what each was sent, what the server was told and what the screen shows. The clock is the test's.
// FERMI_VOICE_SRC points it at another copy of app/src/lib/voice, to see a test fail on it.
import { mock } from 'node:test';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = process.env.FERMI_VOICE_SRC || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../app/src/lib/voice');
const STUB = {
  '../api': 'const r = globalThis.__room; export class HttpError extends Error { constructor(status) { super(String(status)); this.status = status; } } export const setLease = () => {}; export const api = r.api; export const doAction = r.doAction;',
  '../audio': 'const r = globalThis.__room; export const directorAudio = r.clipEl; export const voiceAudio = () => r.voiceEl; export const routeDirectorAudio = () => {}; export const duckClip = (g, s = 0) => { r.clipEl.duck = g; (r.ducks ||= []).push({ g, s, at: Date.now() }); }; export const micDb = () => r.db; export const audioCtx = () => ({}); export const setSink = async () => {}; export const analyseStream = () => {}; export const forgetVoice = () => {};',
  '../control': 'const r = globalThis.__room; export const TAB_ID = "t1"; export const claim = async () => { r.state.control = "mine"; return true; }; export const relinquish = (c) => { r.state.control = c; }; export const onTakeoverRequest = (f) => { r.takeover = f; };',
  '../mobile': 'export const micError = () => null; export const refusedFor = () => null; export const setOnVisible = () => {}; export const unlockAudio = () => {};',
  '../clip-level': 'const r = globalThis.__room; export const measureClip = async () => null; export const applyClipGain = () => {}; export const clipPauses = () => r.pauses; export const wholeClip = (u, signal) => r.wholeClip(u, signal);',
  '../roster': 'const r = globalThis.__room; export const getIds = () => ({ human: "human", host: "voice", director: "director", voices: [{ id: "voice" }] }); export const nameOf = (id) => r.names[id] || id; export const participantConfig = (c, id) => c.participants.find((p) => p.id === id) || {};',
  '../store': 'const r = globalThis.__room; export const getState = () => r.state; export const setState = (p) => { Object.assign(r.state, typeof p === "function" ? p(r.state) : p); r.subs.forEach((f) => f()); }; export const subscribe = (f) => { r.subs.push(f); return () => {}; }; export function captionTurn(id, who, update) { setState((s) => { const i = s.turns.findIndex((t) => t.id === id); const t = i < 0 ? { id, who, text: "", done: false } : s.turns[i]; const nt = { ...t, ...update(t) }; return { turns: i < 0 ? [...s.turns.slice(-5), nt] : s.turns.map((x, j) => (j === i ? nt : x)) }; }); }',
  '../toast': 'export const showToast = (t) => globalThis.__room.toasts.push(t);',
  '../view': 'export const endPause = () => {};',
  '../ui': 'export const muteByHuman = () => {};',
};
registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.includes('/voice/') && STUB[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUB[spec])}`, shortCircuit: true };
    if (ctx.parentURL?.includes('/voice/') && /^\.\/[\w-]+$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
  load(url, ctx, next) { // session.ts has parameter properties, which need more than type stripping
    return url.endsWith('/voice/session.ts') ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' }) } : next(url, ctx);
  },
});

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true });
const peers = []; // every peer connection opened, newest last
globalThis.RTCPeerConnection = class {
  constructor() { this.sent = []; this.connectionState = 'connected'; peers.push(this); }
  addTrack() {} addTransceiver() {}
  createDataChannel() { const p = this; return (this.dc = { readyState: 'open', send: (j) => p.sent.push(JSON.parse(j)), close() { this.readyState = 'closed'; } }); }
  async createOffer() { return { sdp: `offer ${peers.indexOf(this)}` }; } async setLocalDescription() {} async setRemoteDescription() { setTimeout(() => this.dc.onopen?.(), 150); } // the channel opens a moment after the answer
  close() { this.closed = true; }
};
const track = { enabled: true, label: 'MacBook Pro Microphone', readyState: 'live', stop() {} };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } } });
globalThis.fetch = async (url, o) => { const p = peers[Number(String(o.body).split(' ')[1])]; p.url = String(url); p.isCaptions = !/model=/.test(p.url) && !(r.mode === 'thin' && p === peers[0]); return { ok: true, text: async () => 'answer' }; };
URL.createObjectURL ??= () => 'blob:x';
export const revoked = []; URL.revokeObjectURL = (u) => revoked.push(u);

const r = (globalThis.__room = { state: { view: {}, config: { participants: [] }, turns: [] }, subs: [], names: { voice: 'Conn', director: 'Claude', fable: 'Alpha', human: 'Nic' }, forwarded: [], toasts: [], pauses: [],
  clipEl: { currentTime: 0, duration: 20, paused: false, play: async () => {}, pause() {} }, voiceEl: { muted: false, play: async () => {} }, db: -80,
  doAction: async (name) => r.onAction?.(name) ?? {},
  api: { rt: async (evs) => { r.forwarded.push(...evs); }, tool: async () => ({ output: {} }), captionsUsage: async () => ({}), captionsLive: async () => ({}),
    session: async () => ({ client_secret: 'k', model: 'm', mode: r.mode, patience_ms: 800 }), captionsSession: async () => ({ client_secret: 'k', model: 'c', commit: r.commit }) } });
const voice = await import(pathToFileURL(path.join(SRC, 'index.ts')).href);
const scheduler = await import(pathToFileURL(path.join(SRC, 'scheduler.ts')).href);
const relay = await import(pathToFileURL(path.join(SRC, 'relay.ts')).href);
export const flush = async () => { for (let i = 0; i < 12; i += 1) await new Promise((res) => setImmediate(res)); };
export const pass = async (ms) => { for (let t = 0; t < ms; t += 50) { mock.timers.tick(50); await flush(); } };

/** A joined room, the greeting over. `commit`: how the captions model commits (client: words as spoken; server: after
 *  its own silence). `mode`: "conversational" or "thin". */
export async function join({ commit = 'client', mode = 'conversational', captions = true } = {}) {
  voice.disconnect(); await flush();
  Object.assign(r, { mode, commit, onAction: null, forwarded: [], toasts: [], pauses: [], db: -80, wholeClip: async (u) => `blob:${u}` });
  Object.assign(r.clipEl, { currentTime: 0, onplaying: null, src: '' }); r.voiceEl.muted = false;
  r.state = { room: 'active', conn: 'ready', control: 'free', ended: false, view: { captions: true }, held: false, muted: false, humanTalking: false, voiceTalking: false, directorTalking: false, responding: false, quiet: false, walkthrough: null, tasks: [], turns: [], captionLag: [], rtt: [], speechMs: 0,
    rtUsage: { input: 0, output: 0, cachedIn: 0, audioIn: 0, textIn: 0, audioOut: 0, textOut: 0, lastInput: 0, responses: 0 }, liveCaptions: 'off', captionsOn: true,
    config: { transcription: captions ? {} : { live_captions: false }, participants: [{ id: 'human', name: 'Nic' }, { id: 'voice', name: 'Conn' }, { id: 'director', name: 'Claude' }, { id: 'fable', name: 'Alpha' }] } };
  peers.length = 0; revoked.length = 0;
  await voice.connect(); await pass(300);
  const room = {
    r, voice, scheduler, relay, pass, peers,
    get host() { return peers.filter((p) => !p.closed && p.dc.readyState === 'open' && p !== room.cap).at(-1); },
    get cap() { return captions ? peers.filter((p) => !p.closed && p.sent && p.isCaptions).at(-1) : undefined; },
    n: 0,
    ev: (type, o = {}) => { room.host.dc.onmessage({ data: JSON.stringify({ type, event_id: `e${(room.n += 1)}`, ...o }) }); },
    start: (id) => room.ev('input_audio_buffer.speech_started', { item_id: id }),
    stop: (id) => { room.ev('input_audio_buffer.speech_stopped', { item_id: id }); room.ev('input_audio_buffer.committed', { item_id: id }); },
    final: (id, transcript) => room.ev('conversation.item.input_audio_transcription.completed', { item_id: id, transcript }),
    words: (text, item = 'c1') => room.cap.dc.onmessage({ data: JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: item, delta: text }) }),
    creates: () => peers.flatMap((p) => p.sent).filter((e) => e.type === 'response.create').length,
    sent: (type) => peers.flatMap((p) => p.sent).filter((e) => e.type === type),
    /** the provider makes the reply the app asked for, and it is heard (`heard`) */
    reply(id, { heard = true, done = true } = {}) { room.ev('response.created', { response: { id } }); if (heard) { room.ev('output_audio_buffer.started', { response_id: id }); if (done) { room.ev('response.done', { response: { id, status: 'completed', output: [] } }); room.ev('output_audio_buffer.stopped', { response_id: id }); } } },
    async clip(url, text) { voice.sayFromServer({ id: url, url, text, by: 'director' }); await flush(); r.clipEl.onplaying?.(); await flush(); },
    /** the human's words as the server's record has them */
    record: () => r.forwarded.filter((e) => /transcription\.completed$/.test(e.type) && e.transcript).map((e) => e.transcript),
    captions: () => r.state.turns.filter((t) => t.who === 'human').map((t) => t.text),
  };
  if (mode !== 'thin') { await pass(100); room.reply('greet'); await pass(100); }
  return room;
}
