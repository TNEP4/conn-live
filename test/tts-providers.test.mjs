// B226: agent voices off OpenAI's TTS (shut down 6 Jan 2027). Gemini 3.8 Flash-Lite TTS is the default, ElevenLabs v4
// Turbo the fast option, OpenAI what is left. Agents write one format (inline [tags]); the room converts it per model
// (server/speech.mjs speechFor) and strips it from everything but the speech itself. Mocked HTTP and a fake encoder for
// the providers; a real room on the fake voice for "no tag reaches the chat, the captions or the transcript".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-tts-test-'));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
for (const k of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ELEVENLABS_API_KEY', 'XI_API_KEY']) delete process.env[k];

const P = await import('../server/providers.mjs');
const { speechFor, stripTags, hasTag, respell, spokenMs } = await import('../server/speech.mjs');
const { ttsCost, ttsProvider } = await import('../server/prices.mjs');
const { elevenlabsKey, defaults } = await import('../server/config.mjs');
const { TAGS_GUIDE } = await import('../server/named-agents.mjs');

const enc = new TextEncoder();
const stream = (pieces) => new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(typeof p === 'string' ? enc.encode(p) : p); c.close(); } });
const sse = (events) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
/** run tts() against a mocked fetch, the real providers (not the fake voice) -> { calls, chunks, out } */
async function real(args, respond, env = {}) {
  const calls = []; const saved = {};
  for (const [k, v] of Object.entries({ CONN_LIVE_FAKE_PROVIDERS: '0', ...env })) { saved[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v; }
  P._setFetch(async (url, init) => { calls.push({ url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null }); return respond(String(url)); });
  const chunks = [];
  try { const out = await P.tts({ ...args, onChunk: (b) => chunks.push(Buffer.from(b)) }); return { calls, chunks, out }; }
  finally { P._setFetch(null); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const LINE = '[thoughtfully] The second slide matters. It reads... [reading softly, slower] "Teams that review weekly ship twice as often." [warmly] A correlation, not a CAUSE. [pause] Fair, Nic? [laughs]';
const GEMINI_EVENTS = /<(short pause|long pause|laugh|chuckle|sigh|gasp|exhales|breath|throat-clearing|[a-z -]+)>/g;

// ---------------------------------------------------------------- the one format, per model

test('B226 speechFor: ElevenLabs keeps the tags (its own syntax), pauses become ellipses, no angle events', () => {
  const { text } = speechFor('elevenlabs', LINE);
  assert.match(text, /^\[thoughtfully\] The second slide/);
  assert.match(text, /\[reading softly, slower\] "Teams/);
  assert.match(text, /CAUSE\.\.\. Fair/, 'a [pause] after a full stop is one ellipsis');
  assert.match(text, /\[laughs\]$/);
  assert.doesNotMatch(text, /<[a-z]/);
  assert.equal(speechFor('elevenlabs', 'Plain line.', { tag: 'warm' }).text, '[warm] Plain line.', 'the default tag in front of an untagged line');
  assert.equal(speechFor('elevenlabs', '[gently] Tagged.', { tag: 'warm' }).text, '[gently] Tagged.', 'a line with its own tag keeps it');
});

test('B226 speechFor: Gemini gets one segment per delivery (its style) and inline events for sounds, no square tags', () => {
  const g = speechFor('google', LINE);
  assert.deepEqual(g.segments.map((s) => s.style), ['thoughtfully', 'reading softly, slower', 'warmly']);
  assert.equal(g.segments[1].text, '"Teams that review weekly ship twice as often."');
  assert.match(g.segments[2].text, /CAUSE\. <short pause> Fair, Nic\? <laugh>$/);
  for (const s of g.segments) {
    assert.doesNotMatch(s.text, /\[[a-z]/, 'no square tag reaches Gemini');
    for (const m of s.text.matchAll(GEMINI_EVENTS)) assert.ok(['short pause', 'long pause', 'laugh', 'chuckle', 'sigh', 'gasp', 'exhales', 'breath', 'throat-clearing'].includes(m[1]), m[0]);
  }
  // an untagged line takes the default tag as its style; a long persona never goes to style (it drifts the voice)
  assert.deepEqual(speechFor('google', 'Plain line.', { tag: '[warm documentary narration]' }).segments, [{ text: 'Plain line.', style: 'warm documentary narration' }]);
  assert.deepEqual(speechFor('google', 'Plain line.', { instructions: 'x'.repeat(300) }).segments, [{ text: 'Plain line.' }]);
  assert.deepEqual(speechFor('google', 'Plain line.', { instructions: 'Calm and crisp.' }).segments, [{ text: 'Plain line.', style: 'Calm and crisp.' }]);
  // an event an agent wrote by hand is kept for Gemini
  assert.match(speechFor('google', 'Well <chuckle> fine.').text, /Well <chuckle> fine\./);
});

test('B226 speechFor: OpenAI gets no tag or event; the deliveries join its instructions', () => {
  const o = speechFor('openai', LINE, { instructions: 'Calm.' });
  assert.equal(hasTag(o.text), false);
  assert.doesNotMatch(o.text, /<[a-z]/);
  assert.equal(o.instructions, 'Calm. This line: thoughtfully, then reading softly, slower, then warmly.');
});

test('B226 respell: names the voices get wrong are respelled in the TTS input only', () => {
  assert.equal(respell('Got it, Nic. Nicola and Nic-x stay.', ['Nic=Nick']), 'Got it, Nick. Nicola and Nic-x stay.');
  assert.match(speechFor('google', '[warmly] Hi Nic.', { pronounce: ['Nic=Nick'] }).text, /Hi Nick\./);
  assert.equal(stripTags('[warmly] Hi Nic.'), 'Hi Nic.', 'what is shown keeps the real spelling');
});

test('B226 stripTags: tags and events go, spacing stays right; markdown and the room\'s own markers are untouched', () => {
  assert.equal(stripTags(LINE), 'The second slide matters. It reads... "Teams that review weekly ship twice as often." A correlation, not a CAUSE. Fair, Nic?');
  assert.equal(stripTags('Wow [laughs].'), 'Wow.');
  assert.equal(stripTags('Hi <chuckle> there <short pause> ok.'), 'Hi there ok.');
  for (const keep of ['See [the docs](https://x.y) now', '- [x] done\n  - [ ] open', '[DIRECTOR said aloud] hi', '[TASK t3 delivered by Codex]', 'a[1] footnote', '  indented\n    code']) assert.equal(stripTags(keep), keep, keep);
  assert.equal(stripTags('  [excited] indented'), '  indented', 'a line start keeps its indentation');
  assert.equal(spokenMs('[warmly] [laughs] Hello there.'), spokenMs('Hello there.'), 'spokenMs counts what is said');
  assert.match(TAGS_GUIDE, /\[warmly\]/); assert.match(TAGS_GUIDE, /stage direction/);
});

test('B226 review: whether a line answered a task is judged on its words, never its tags', async () => {
  const { answerAct, invitationOnly, onlyPromises, prefaceOnly } = await import('../server/actions.mjs');
  assert.equal(answerAct('room.say', { text: '[warmly] On it.' }), answerAct('room.say', { text: 'On it.' }));
  assert.equal(answerAct('room.say', { text: '[warmly] On it.' }), null, 'a tagged promise answers nothing');
  assert.equal(answerAct('room.say', { text: '[laughs]' }), null, 'a tag alone says nothing');
  assert.equal(onlyPromises('[gently] One moment.'), true);
  assert.equal(invitationOnly('[warmly] Go ahead.'), true, 'a tagged invitation is still only an invitation');
  assert.equal(prefaceOnly('[curious] Quick question for you.'), true);
});

test('B226 review: stripping never changes code or Markdown: indexing, code spans, fenced blocks, reference links', async () => {
  for (const keep of ['const cost = prices[model];', 'a[i][j] and arr[0]', 'see [the docs][ref] for more', '[ref]: https://example.com/a', '[the docs]\n\n[the docs]: https://x.y',
    'Use `map[key]` and `[warmly]` here.', '```js\nconst x = list[index]; // [warmly] stays\nconsole.log("[laughs]");\n```', '~~~\n[sighs]\n~~~', 'call(f)[name]', '{a}[b]'])
    assert.equal(stripTags(keep), keep, keep);
  assert.equal(stripTags('```js\nx[i]\n```\n[warmly] Done. [laughs]'), '```js\nx[i]\n```\nDone.', 'speech outside the code still loses its tags');
  assert.equal(hasTag('prices[model]'), false);
  assert.equal(stripTags('{"say":"[warmly] Hi there. [laughs]"}'), '{"say":"Hi there."}', 'a tag glued to a quote leaves no space');
  // the diverted written copy in a real room keeps its code (checked in the room test below too)
  const { speechShape } = await import('../server/speech.mjs');
  assert.ok(!speechShape('```js\nconst cost = prices[model];\n```').ok);
});

test('B226 review: the default delivery holds until the line\'s first tag, on every model', () => {
  assert.equal(speechFor('elevenlabs', 'First. [gently] Last.', { tag: 'warm' }).text, '[warm] First. [gently] Last.');
  assert.equal(speechFor('openai', 'First. [gently] Last.', { tag: 'warm' }).instructions, 'This line: warm, then gently.');
  assert.deepEqual(speechFor('google', 'First. [gently] Last.', { tag: 'warm' }).segments.map((g) => g.style), ['warm', 'gently']);
  assert.equal(speechFor('elevenlabs', '[gently] Only.', { tag: 'warm' }).text, '[gently] Only.');
});

test('B226 review: acknowledgements are keyed by what they will sound like (resolved model and cast voice)', async () => {
  const { createAcknowledgements } = await import('../server/acknowledgements.mjs');
  const names = [];
  const ctx = { config: { participants: [{ id: 'alpha', kind: 'agent', name: 'Alpha', voice: 'cedar' }, { id: 'codex', kind: 'agent', name: 'Codex', voice: 'cedar' }], tts_pronounce: [] },
    store: { stat: async () => null }, live: () => true };
  const acks = createAcknowledgements(ctx, { render: async (id, text, { name }) => { names.push(name); return `/audio/${name}`; }, clone: async (u) => u, issue: () => {} });
  await acks.warm();
  assert.equal(new Set(names).size, 6, 'Alpha and Codex both say "cedar" but sound different on Gemini: their own lines each');
  const before = names.length; ctx.config.tts_pronounce = ['Nic=Nick']; await acks.warm();
  assert.equal(names.length, before + 6, 'a new respelling makes new lines');
});

test('B226 review: doctor checks the providers the room will really use', () => {
  const room = (participants, extra = {}) => ({ participants, ...extra });
  const h = { id: 'voice', kind: 'voice', role: 'host', voice: 'marin' };
  const saved = { g: process.env.GEMINI_API_KEY, e: process.env.ELEVENLABS_API_KEY, f: process.env.CONN_LIVE_FAKE_PROVIDERS };
  process.env.CONN_LIVE_FAKE_PROVIDERS = '0';
  try {
    delete process.env.GEMINI_API_KEY; delete process.env.ELEVENLABS_API_KEY;
    assert.deepEqual(P.speechProviders(room([h, { id: 'director', kind: 'agent', voice: 'cedar' }])), ['openai'], 'no Gemini key: the default falls back, so no ffmpeg needed');
    process.env.GEMINI_API_KEY = 'g';
    assert.deepEqual(P.speechProviders(room([h, { id: 'director', kind: 'agent', voice: 'cedar' }])), ['google'], 'the implicit default is Gemini');
    assert.deepEqual(P.speechProviders(room([h, { id: 'a', kind: 'agent', voice: 'x', speak_aloud: false }])), [], 'a silent agent needs nothing');
    assert.deepEqual(P.speechProviders(room([h], { host: { mode: 'thin' } })), ['google'], 'a thin host speaks through TTS');
    assert.deepEqual(P.speechProviders(room([h, { id: 'c', kind: 'agent', voice: 'v', tts_model: 'eleven_v4_turbo' }])), ['elevenlabs']);
  } finally { for (const [k, v] of [['GEMINI_API_KEY', saved.g], ['ELEVENLABS_API_KEY', saved.e], ['CONN_LIVE_FAKE_PROVIDERS', saved.f]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('B226 review: a job result in the record has its words, never its room block\'s tags', async () => {
  const { createRecord } = await import('../server/record.mjs');
  const r = createRecord({ nameOf: (x) => x });
  r.add({ seq: 1, ts: new Date().toISOString(), tag: 'JOB=', src: 'alpha', text: 'j1 done', data: { job: 'j1', agent: 'alpha', result: 'Done. {"say":"[warmly] Hi there. [laughs]"}' } });
  const md = r.markdown();
  assert.match(md, /Hi there\./); assert.equal(hasTag(md.replace(/^<!--.*-->$/m, '')), false, md);
});

test('B226 review: both voice samples load, and every agent in them may run', async () => {
  const { buildConfig } = await import('../server/config.mjs');
  const { adapter } = await import('../server/runtimes.mjs');
  for (const f of ['gemini-voices', 'elevenlabs-voices']) {
    const { config } = buildConfig(TMP, JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/samples', `${f}.config.json`), 'utf8')));
    for (const p of config.participants.filter((x) => x.kind === 'agent')) assert.doesNotThrow(() => adapter({ config }, p.runtime), `${f}: ${p.id} on ${p.runtime}`);
  }
});

// ---------------------------------------------------------------- dispatch, mocked HTTP

test('B226 tts: eleven_* goes to ElevenLabs streaming (mp3 44.1 kHz 128 kbps), tags in, the key in xi-api-key', async () => {
  const { calls, chunks, out } = await real({ text: LINE, model: 'eleven_v4_turbo', voice: 'cedar', who: ['codex', 'Codex'], tag: 'warm' },
    () => new Response(stream(['ID3', 'mp3a', 'mp3b'])), { ELEVENLABS_API_KEY: 'el-test' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/pqHfZKP75CvOlQylNhV4/stream?output_format=mp3_44100_128', 'an OpenAI voice name: the agent\'s cast ElevenLabs voice (the pick for Codex)');
  assert.equal(calls[0].headers['xi-api-key'], 'el-test'); assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].body.model_id, 'eleven_v4_turbo');
  assert.match(calls[0].body.text, /^\[thoughtfully\]/);
  assert.equal(chunks.length, 3); assert.equal(out.toString(), 'ID3mp3amp3b');
  const id = await real({ text: 'Hi.', model: 'eleven_v4', voice: 'onwK4e9ZLuTAKqWW03F9' }, () => new Response(stream(['x'])), { ELEVENLABS_API_KEY: 'el-test' });
  assert.match(id.calls[0].url, /text-to-speech\/onwK4e9ZLuTAKqWW03F9\/stream/, 'an ElevenLabs voice ID is used as given');
});

test('B226 tts: an ElevenLabs refusal says why; no key says which', async () => {
  await assert.rejects(real({ text: 'Hi.', model: 'eleven_v4_turbo' }, () => new Response(JSON.stringify({ detail: { status: 'missing_permissions', message: 'The API key is missing the permission text_to_speech' } }), { status: 401 }), { ELEVENLABS_API_KEY: 'el-test' }),
    /TTS \(ElevenLabs\) failed \(401\): The API key is missing the permission text_to_speech/);
  await assert.rejects(real({ text: 'Hi.', model: 'eleven_v4_turbo' }, () => new Response('x')), /No ELEVENLABS_API_KEY key/);
});

test('B226 tts: gemini-*-tts streams PCM into the mp3 encoder as it arrives; segments, styles, events, respelling', async () => {
  const fed = []; let ended = false;
  const was = P._setMp3Encoder((onData) => ({ write: (pcm) => { fed.push(Buffer.from(pcm)); onData(Buffer.from(`mp3(${pcm.length})`)); }, end: async () => { ended = true; }, kill: () => {} }));
  try {
    const pcm = (n) => Buffer.alloc(n, 1).toString('base64');
    const { calls, chunks, out } = await real({ text: LINE, model: 'gemini-3.8-flash-lite-tts', voice: 'cedar', who: ['codex', 'Codex'], pronounce: ['Nic=Nick'] },
      () => new Response(stream([...sse([{ event_type: 'interaction.start' }, { event_type: 'step.delta', delta: { data: pcm(480) } }]), ...sse([{ event_type: 'step.delta', delta: { data: pcm(960) } }, '[DONE]'])])),
      { GEMINI_API_KEY: 'g-test' });
    assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(calls[0].headers['x-goog-api-key'], 'g-test');
    const b = calls[0].body;
    assert.equal(b.model, 'gemini-3.8-flash-lite-tts'); assert.equal(b.stream, true); assert.deepEqual(b.response_format, { type: 'audio' });
    assert.deepEqual(b.generation_config.speech_config, [{ voice: 'en-us-techagent-4' }], 'an OpenAI voice name: the agent\'s cast Gemini voice');
    const content = b.input[0].content;
    assert.deepEqual(content.map((c) => c.annotations?.[0]?.style), ['thoughtfully', 'reading softly, slower', 'warmly']);
    assert.ok(content.every((c) => c.type === 'text' && c.annotations[0].type === 'speech_metadata'));
    assert.match(content[2].text, /<short pause> Fair, Nick\? <laugh>$/);
    assert.deepEqual(fed.map((x) => x.length), [480, 960], 'each PCM piece goes to the encoder as it lands');
    assert.deepEqual(chunks.map(String), ['mp3(480)', 'mp3(960)'], 'and each encoded piece reaches the clip at once');
    assert.ok(ended); assert.equal(out.toString(), 'mp3(480)mp3(960)');
    // a stream error is a failed line
    await assert.rejects(real({ text: 'Hi.', model: 'gemini-3.8-flash-tts' }, () => new Response(stream(sse([{ event_type: 'error', error: { message: 'quota' } }]))), { GEMINI_API_KEY: 'g-test' }), /TTS \(Gemini\): quota/);
  } finally { P._setMp3Encoder(was); }
});

test('B226 review: a Gemini stream with no audio is a failed line, and nothing reaches the clip (not even the encoder header)', async () => {
  const was = P._setMp3Encoder((onData) => { onData(Buffer.from('ID3header')); return { write: (pcm) => onData(Buffer.from(`mp3(${pcm.length})`)), end: async () => {}, kill: () => {} }; });
  try {
    for (const events of [[], ['[DONE]'], [{ event_type: 'interaction.start' }, { event_type: 'step.delta', delta: { data: '' } }, '[DONE]']]) {
      const chunks = []; let calls = 0;
      process.env.CONN_LIVE_FAKE_PROVIDERS = '0'; process.env.GEMINI_API_KEY = 'g';
      P._setFetch(async () => { calls += 1; return new Response(stream(sse(events))); });
      await assert.rejects(P.tts({ text: 'Hi.', model: 'gemini-3.8-flash-lite-tts', onChunk: (b) => chunks.push(b) }), /the stream had no audio/);
      assert.equal(calls, 1); assert.equal(chunks.length, 0, JSON.stringify(events));
    }
    // with audio, the header held back is published first, then each piece
    const r = await real({ text: 'Hi.', model: 'gemini-3.8-flash-lite-tts' }, () => new Response(stream(sse([{ event_type: 'step.delta', delta: { data: Buffer.alloc(4).toString('base64') } }]))), { GEMINI_API_KEY: 'g' });
    assert.deepEqual(r.chunks.map(String), ['ID3header', 'mp3(4)']);
  } finally { P._setMp3Encoder(was); P._setFetch(null); process.env.CONN_LIVE_FAKE_PROVIDERS = '1'; delete process.env.GEMINI_API_KEY; }
});

test('B226 review: the real encoder (ffmpeg) turns an empty Gemini stream into an error, not a 44-byte clip', async (t) => {
  const { spawnSync } = await import('node:child_process');
  if (spawnSync(process.env.CONN_LIVE_FFMPEG || 'ffmpeg', ['-version']).status !== 0) return t.skip('no ffmpeg here');
  const chunks = [];
  process.env.CONN_LIVE_FAKE_PROVIDERS = '0'; process.env.GEMINI_API_KEY = 'g'; P._setFetch(async () => new Response(stream(sse(['[DONE]']))));
  try { await assert.rejects(P.tts({ text: 'Hi.', model: 'gemini-3.8-flash-tts', onChunk: (b) => chunks.push(b) }), /no audio/); }
  finally { P._setFetch(null); process.env.CONN_LIVE_FAKE_PROVIDERS = '1'; delete process.env.GEMINI_API_KEY; }
  assert.equal(chunks.length, 0, 'not even the ID3 header');
  // and real PCM comes out as real mp3 frames
  const r = await real({ text: 'Hi.', model: 'gemini-3.8-flash-tts' }, () => new Response(stream(sse([{ event_type: 'step.delta', delta: { data: Buffer.alloc(24000 * 2 * 0.5).toString('base64') } }]))), { GEMINI_API_KEY: 'g' });
  assert.ok(r.out.length > 2000, `${r.out.length} bytes of mp3`);
});

test('B226 review: no encoder, no Gemini request; an encoder that dies mid-line cancels the request', async () => {
  let calls = 0;
  const failing = P._setMp3Encoder(() => { const e = Object.assign(new Error('Gemini TTS needs ffmpeg on the PATH'), { status: 500 }); const no = Promise.reject(e); no.catch(() => {}); return { ready: no, done: no, write() {}, end: () => no, kill() {} }; });
  try {
    await assert.rejects(real({ text: 'Hi.', model: 'gemini-3.8-flash-tts' }, () => { calls += 1; return new Response(stream([])); }, { GEMINI_API_KEY: 'g' }), /needs ffmpeg/);
    assert.equal(calls, 0, 'nothing billable was asked for');
  } finally { P._setMp3Encoder(failing); }
  let die; let aborted = false;
  const dying = P._setMp3Encoder(() => { let fail; const done = new Promise((_, no) => { fail = no; }); done.catch(() => {}); die = () => fail(Object.assign(new Error('TTS (Gemini): the mp3 encoder failed (1)'), { status: 502 })); return { ready: Promise.resolve(), done, write() { die(); }, end: () => done, kill() {} }; });
  try {
    await assert.rejects(real({ text: 'Hi.', model: 'gemini-3.8-flash-tts' }, () => new Response(new ReadableStream({
      start(c) { c.enqueue(enc.encode(sse([{ event_type: 'step.delta', delta: { data: Buffer.alloc(8).toString('base64') } }]).join(''))); }, // ...and never ends
      cancel() { aborted = true; },
    })), { GEMINI_API_KEY: 'g' }), /mp3 encoder failed/);
    assert.ok(aborted, 'the stream was cancelled');
  } finally { P._setMp3Encoder(dying); }
});

test('B226 review: Gemini SSE events survive any chunking, a CRLF split between two chunks included', async () => {
  const pcm = (x) => ({ event_type: 'step.delta', delta: { data: Buffer.from(x).toString('base64') } });
  const whole = sse([pcm('1'), pcm('2'), pcm('3')]).join('').replace(/\n/g, '\r\n');
  const all = [];
  for (let cut = 1; cut < whole.length; cut++) {
    const got = [];
    for await (const e of P.sseEvents(stream([whole.slice(0, cut), whole.slice(cut)]))) got.push(Buffer.from(e.delta.data, 'base64').toString());
    all.push(got.join(''));
  }
  assert.ok(all.every((x) => x === '123'), `lost events at some cut: ${[...new Set(all)].join(',')}`);
  const bytes = enc.encode(whole); const one = [];
  for await (const e of P.sseEvents(stream([...bytes].map((b) => new Uint8Array([b]))))) one.push(Buffer.from(e.delta.data, 'base64').toString());
  assert.equal(one.join(''), '123', 'byte by byte');
});

test('B226 tts: anything else stays on OpenAI, without tags; no model is Gemini Flash-Lite; no Gemini key falls back', async () => {
  const o = await real({ text: '[warmly] Hello [laughs]', model: 'gpt-4o-mini-tts', voice: 'coral', instructions: 'Calm.' }, () => new Response(stream(['mp3'])), { OPENAI_API_KEY: 'o-test' });
  assert.equal(o.calls[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(o.calls[0].body.input, 'Hello'); assert.equal(o.calls[0].body.voice, 'coral');
  assert.equal(o.calls[0].body.instructions, 'Calm. This line: warmly.');
  process.env.GEMINI_API_KEY = 'g'; assert.equal(P.ttsModelOf(undefined), 'gemini-3.8-flash-lite-tts'); delete process.env.GEMINI_API_KEY;
  process.env.CONN_LIVE_FAKE_PROVIDERS = '0';
  try {
    process.env.ELEVENLABS_API_KEY = 'e'; assert.equal(P.ttsModelOf('gemini-3.8-flash-tts'), 'eleven_v4_turbo', 'no Gemini key: ElevenLabs when it has one');
    delete process.env.ELEVENLABS_API_KEY; assert.equal(P.ttsModelOf('gemini-3.8-flash-tts'), 'gpt-4o-mini-tts', 'else OpenAI');
  } finally { process.env.CONN_LIVE_FAKE_PROVIDERS = '1'; }
  assert.equal(defaults().participants[2].tts_model, 'gemini-3.8-flash-lite-tts', 'the director\'s default voice is Gemini Flash-Lite');
});

test('B226 voices and keys: each provider gets its own kind of voice; the ElevenLabs key is found like the others', () => {
  assert.equal(P.ttsVoice('gemini-3.8-flash-lite-tts', 'en-gb-storyteller-2'), 'en-gb-storyteller-2');
  assert.equal(P.ttsVoice('gemini-3.8-flash-lite-tts', 'cedar', ['codex']), 'en-us-techagent-4');
  assert.equal(P.ttsVoice('gemini-3.8-flash-lite-tts', 'marin', ['voice', 'Conn']), P.AGENT_VOICES.google.host, 'the thin host has its own');
  assert.equal(P.ttsVoice('eleven_v4_turbo', '', ['x', 'Claude']), 'iP95p4xoKVk53GoZ742B');
  assert.equal(P.ttsVoice('gpt-4o-mini-tts', 'cjVigY5qzO86Huf0OWal'), 'cedar');
  assert.equal(elevenlabsKey(), null);
  process.env.XI_API_KEY = 'xi'; assert.equal(elevenlabsKey(), 'xi');
  process.env.ELEVENLABS_API_KEY = 'el'; assert.equal(elevenlabsKey(), 'el', 'ELEVENLABS_API_KEY first');
  delete process.env.XI_API_KEY; delete process.env.ELEVENLABS_API_KEY;
});

test('B226 metering: per character for ElevenLabs (tags count), tokens and audio for Gemini (doubling 1 Jan 2027)', () => {
  assert.equal(ttsProvider('eleven_v4_turbo'), 'elevenlabs'); assert.equal(ttsProvider('gemini-3.8-flash-lite-tts'), 'google'); assert.equal(ttsProvider('gpt-4o-mini-tts'), 'openai'); assert.equal(ttsProvider('gemini-live-1'), 'openai');
  assert.equal(ttsCost('eleven_v4_turbo', { chars: 1000 }).usd, 0.04);
  assert.equal(ttsCost('eleven_v4', { chars: 500 }).usd, 0.04);
  assert.equal(ttsCost('eleven_v9_future', { chars: 1000 }).usd, 0.08, 'an unknown ElevenLabs model is priced as v4');
  const dec = ttsCost('gemini-3.8-flash-lite-tts', { chars: 400, seconds: 10, at: '2026-12-17T12:00:00Z' });
  assert.equal(dec.usd, (100 * 0.5 + 250 * 6) / 1e6); assert.equal(dec.audio_tokens, 250);
  assert.equal(ttsCost('gemini-3.8-flash-lite-tts', { chars: 400, seconds: 10, at: '2027-01-02T00:00:00Z' }).usd, (100 * 1 + 250 * 12) / 1e6);
  assert.equal(ttsCost('gpt-4o-mini-tts', { chars: 400, seconds: 60 }).usd, Math.round(((100 * 0.6) / 1e6 + 0.015) * 1e6) / 1e6);
});

// ---------------------------------------------------------------- a real room: tags never reach the chat, captions or transcript

let S; let DIR;
before(async () => {
  DIR = path.join(TMP, 'session'); fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Tags room', participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'achird', tts_tag: 'warm' },
    { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'charon', tts_model: 'eleven_v4_turbo' },
  ] }));
  const { startServer } = await import('../server/index.mjs');
  for (let i = 0; i < 10; i++) { try { S = await startServer({ dir: DIR, port: 4730 + Math.floor(Math.random() * 60), quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B226: a tagged line is spoken with its tags, and no tag reaches VOICE, the say push (captions), the voices\' copy, the chat or the transcript', async () => {
  const { doAction } = await import('../server/actions.mjs');
  const pushes = []; const push = S.ctx.bus.push.bind(S.ctx.bus); S.ctx.bus.push = (ch, m) => { pushes.push({ ch, ...m }); return push(ch, m); };
  const injects = []; const inject = S.ctx.inject; S.ctx.inject = (item, ...rest) => { injects.push(JSON.stringify(item)); return inject(item, ...rest); };
  try {
    const r = await doAction(S.ctx, 'room.say', { text: LINE }, { by: 'director', channel: 'room' });
    assert.equal(r.spoken, true);
    // a list goes to the chat as written and is said as sentences: the chat copy has no tags either
    S.ctx.floor = null;
    await doAction(S.ctx, 'room.say', { text: '[excited] Three options:\n- [warmly] ship now\n- wait\n- [gently] pilot', spoken: '[excited] Three options: ship now, wait, or a pilot.' }, { by: 'director', channel: 'room' });
    // code in a diverted answer is kept exactly (B226 review: `prices[model]` once became `prices`)
    await doAction(S.ctx, 'room.say', { text: '[thoughtfully] The fix:\n```js\nconst cost = prices[model];\n```', spoken: '[thoughtfully] The fix reads the price by model.' }, { by: 'director', channel: 'room' });
    // a line that is never said lands in the chat, marked, without its tags (codex was not addressed)
    await doAction(S.ctx, 'room.say', { text: '[dry] It is a one-line fix. [laughs]' }, { by: 'codex', channel: 'room' });
    await new Promise((res) => setTimeout(res, 1300)); // the record is rebuilt a second after the events
    const voices = S.ctx.bus.recent.filter((e) => e.tag === 'VOICE');
    assert.ok(voices.length >= 2);
    for (const v of voices) assert.equal(hasTag(v.text), false, `VOICE: ${v.text}`);
    assert.equal(voices[0].text, stripTags(LINE));
    const says = pushes.filter((p) => p.ch === 'say'); assert.ok(says.length >= 2);
    for (const p of says) assert.equal(hasTag(p.text), false, `say push: ${p.text}`);
    const aloud = injects.filter((x) => /said aloud\]/.test(x)); assert.ok(aloud.length >= 2);
    for (const x of aloud) assert.equal(hasTag(x), false, x);
    const chat = S.ctx.chatList(); assert.ok(chat.some((m) => /one-line fix/.test(m.text)) && chat.some((m) => /Three options/.test(m.text)));
    for (const m of chat) assert.equal(hasTag(m.text), false, `chat: ${m.text}`);
    assert.ok(chat.some((m) => /^- ship now$/m.test(m.text)), 'the list keeps its words and its markdown');
    assert.ok(chat.some((m) => m.text.includes('const cost = prices[model];') && m.text.startsWith('The fix:')), 'the code is intact, the tag is gone');
    const transcript = fs.readFileSync(path.join(DIR, 'transcript.md'), 'utf8');
    assert.match(transcript, /Teams that review weekly/);
    for (const t of ['[thoughtfully]', '[reading softly, slower]', '[warmly]', '[laughs]', '[pause]', '[excited]', '[dry]', '[gently]']) assert.ok(!transcript.includes(t), `transcript has ${t}`);
    const chatMd = fs.readFileSync(path.join(DIR, 'chat.md'), 'utf8'); assert.equal(hasTag(chatMd), false);
    // the meter counted what was sent (the default tag too, on the fake voice: the director's Gemini default)
    const rt = S.ctx.bus.recent.find((e) => e.tag === 'RT' && e.data?.tts);
    assert.equal(rt.data.provider, 'google'); assert.equal(rt.data.model, 'gemini-3.8-flash-lite-tts');
    // the usage ledger's tts rows carry the provider (usage.mjs hardcoded openai before B226)
    const { harvest } = await import('../server/usage.mjs');
    const { records } = await harvest(DIR, { out: path.join(TMP, 'usage'), transcripts: false });
    const tts = records.filter((x) => x.component === 'tts'); assert.ok(tts.length >= 2);
    for (const x of tts) { assert.equal(x.provider, ttsProvider(x.model)); assert.ok(x.chars > 0); }
    assert.ok(tts.some((x) => x.provider === 'google') && tts.some((x) => x.provider === 'elevenlabs'), 'Codex\'s prepared acknowledgements are ElevenLabs')
    // the room cast Codex at start (its 'charon' is no ElevenLabs voice): one CAST line, and its lines use that voice
    const cast = S.ctx.bus.recent.filter((e) => e.tag === 'CAST' && e.data?.agent === 'codex');
    assert.equal(cast.length, 1); assert.match(cast[0].text, /^voice: Codex -> pqHfZKP75CvOlQylNhV4, .*favorite/);
    assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'RT' && e.data?.tts && e.src === 'codex' && e.data.voice === 'pqHfZKP75CvOlQylNhV4'));
  } finally { S.ctx.bus.push = push; S.ctx.inject = inject; }
});
