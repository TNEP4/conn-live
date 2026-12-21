// B226 voice casting for any agent (server/voice-match.mjs, server/voices.json): distinct voices in a room, Nic's
// favorites first, the same voice for the same agent across a project's rooms, an explicit voice always wins, and five
// sample rooms cast sensibly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-cast-test-'));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1' });
const M = await import('../server/voice-match.mjs');
const { buildConfig } = await import('../server/config.mjs');

const room = (project, title, agents, extra = {}) => {
  const dir = path.join(TMP, project, title.replace(/\W+/g, '-').toLowerCase()); fs.mkdirSync(dir, { recursive: true });
  const { config } = buildConfig(dir, { title, participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' }, ...agents], ...extra });
  const events = [];
  return { ctx: { dir, config, bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }) } }, events };
};
const voiceOf = (ctx, id, provider = 'google') => ctx.voiceCast.get(`${provider}:${id}`)?.voice;
const byId = (provider) => new Map(M.CATALOG[provider].map((v) => [v.id, v]));

test('B226 catalog: 25 to 45 voices per provider, every one tagged, Nic\'s picks marked favorite', () => {
  for (const p of M.PROVIDERS) {
    const list = M.CATALOG[p];
    assert.ok(list.length >= 25 && list.length <= 45, `${p}: ${list.length}`);
    assert.equal(new Set(list.map((v) => v.id)).size, list.length, 'no duplicate ids');
    for (const v of list) {
      for (const f of ['gender', 'accent', 'age', 'pitch', 'energy', 'warmth', 'pace', 'about']) assert.ok(v[f], `${p} ${v.id} ${f}`);
      assert.ok(v.register.length && v.register.every((r) => ['narrator', 'conversational', 'technical', 'playful', 'authoritative'].includes(r)), `${v.id} register`);
      assert.ok(v.roles.length, `${v.id} roles`);
    }
    assert.equal(list.filter((v) => v.favorite).length, 5, `${p}: Nic's five picks`);
    for (const id of Object.values(M.CATALOG.cast[p])) assert.ok(byId(p).get(id)?.favorite, `${p}: cast ${id} is a favorite`);
  }
});

test('B226 matcher: the usual agents get Nic\'s picks; an explicit voice always wins and is never given to another', () => {
  const { ctx, events } = room('proj-a', 'Weekly', [
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' }, { id: 'alpha', kind: 'agent', name: 'Alpha', voice: 'coral' },
    { id: 'codex', kind: 'agent', name: 'Codex', voice: 'ash' }, { id: 'neon', kind: 'agent', name: 'Neon', voice: 'auto' },
  ], { host: { mode: 'thin' } });
  M.castRoom(ctx);
  assert.deepEqual(['director', 'alpha', 'codex', 'neon', 'voice'].map((id) => voiceOf(ctx, id)), ['en-us-elio', 'en-gb-storyteller-2', 'en-us-techagent-4', 'autonoe', 'erinome']);
  assert.ok(events.some((e) => e.tag === 'CAST' && /^voice: Codex -> en-us-techagent-4, .*favorite/.test(e.text)), events.map((e) => e.text).join('\n'));
  // an explicit, fitting voice wins, and nobody else gets it
  const r2 = room('proj-b', 'Override', [{ id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'en-us-techagent-4' }, { id: 'codex', kind: 'agent', name: 'Codex', voice: 'auto' }]);
  M.castRoom(r2.ctx);
  assert.equal(r2.ctx.voiceCast.has('google:director'), false, 'an explicit voice is not cast');
  assert.equal(M.castVoiceOf(r2.ctx, r2.ctx.config.participants.find((p) => p.id === 'director'), 'gemini-3.8-flash-lite-tts'), 'en-us-techagent-4');
  assert.notEqual(voiceOf(r2.ctx, 'codex'), 'en-us-techagent-4', 'Codex\'s pick was taken: it gets another');
  // ElevenLabs too
  const r3 = room('proj-c', 'Fast', [{ id: 'codex', kind: 'agent', name: 'Codex', voice: 'ash', tts_model: 'eleven_v4_turbo' }]);
  M.castRoom(r3.ctx); assert.equal(voiceOf(r3.ctx, 'codex', 'elevenlabs'), 'pqHfZKP75CvOlQylNhV4');
});

test('B226 matcher: favorites rank higher; a voice_hint steers the pick', () => {
  const eng = M.rank('google', { id: 'eng', name: 'Eng', voice_hint: 'technical engineer' });
  assert.ok(eng[0].voice.favorite, `${eng[0].voice.id}`);
  const fav = eng.find((r) => r.voice.favorite); const same = M.rank('google', { id: 'eng', name: 'Eng', voice_hint: 'technical engineer' });
  assert.deepEqual(same.map((r) => r.voice.id), eng.map((r) => r.voice.id), 'deterministic');
  assert.ok(fav.why.includes('favorite'));
  const top = M.rank('google', { id: 'n', name: 'Nana', voice_hint: 'calm older British woman narrator' })[0].voice;
  assert.equal(top.gender, 'female'); assert.equal(top.accent, 'british');
  const el = M.rank('elevenlabs', { id: 'n', name: 'Narrator', voice_hint: 'calm older British narrator' })[0].voice;
  assert.equal(el.accent, 'british');
  assert.equal(M.rank('elevenlabs', { id: 'n', name: 'Nana', voice_hint: 'calm older British narrator' })[0].voice.gender, 'female', 'a grandmother\'s name says the gender');
});

test('B226 matcher: stable for the same agent across rooms of one project, joining mid-room casts only the newcomer', () => {
  const agents = [{ id: 'skeptic', kind: 'agent', name: 'Red', voice: 'auto', instructions: 'Push back on every claim.' }, { id: 'analyst', kind: 'agent', name: 'Ana', voice: 'auto', instructions: 'Data analyst.' }];
  const a = room('acme', 'Monday', agents); M.castRoom(a.ctx);
  const b = room('acme', 'Tuesday', [...agents].reverse()); M.castRoom(b.ctx);
  assert.equal(voiceOf(b.ctx, 'skeptic'), voiceOf(a.ctx, 'skeptic')); assert.equal(voiceOf(b.ctx, 'analyst'), voiceOf(a.ctx, 'analyst'));
  // a newcomer mid-room: one new CAST line, the others keep theirs
  const before = new Map(a.ctx.voiceCast);
  a.ctx.config.participants.push({ id: 'coach', kind: 'agent', name: 'Coach', voice: 'auto', instructions: 'A warm coach.' }); a.events.length = 0;
  M.castRoom(a.ctx);
  assert.deepEqual(a.events.filter((e) => e.tag === 'CAST').map((e) => e.data.agent), ['coach']);
  for (const [k, v] of before) assert.deepEqual(a.ctx.voiceCast.get(k), v);
  // a remembered voice already taken in this room goes to the room's explicit owner; the agent gets another
  const c = room('acme', 'Wednesday', [{ id: 'owner', kind: 'agent', name: 'Owner', voice: voiceOf(a.ctx, 'skeptic') }, agents[0]]); M.castRoom(c.ctx);
  assert.notEqual(voiceOf(c.ctx, 'skeptic'), voiceOf(a.ctx, 'skeptic'));
});

// the five sample rooms: every speaker cast, all distinct, each cast sensibly
const SAMPLES = [
  ['A pricing debate', 'Q1 pricing: raise the Pro plan?', [
    ['bull', 'Bull', 'Argues for raising the price; upbeat, persuasive.'], ['bear', 'Bear', 'Skeptic: pushes back on the price rise, blunt.'], ['cfo', 'CFO', 'Finance lead: margins, numbers, calm and serious.']],
  (c) => { assert.ok(c.bear.roles.some((r) => ['skeptic', 'critic'].includes(r)) || c.bear.register.includes('authoritative'), 'Bear pushes back'); assert.ok(c.cfo.roles.some((r) => ['finance', 'executive', 'advisor', 'analyst'].includes(r)), 'CFO sounds like finance'); }],
  ["A kids' story", 'Bedtime story: the dragon who was afraid of the dark', [
    ['narrator', 'Narrator', 'Warm bedtime storyteller for kids, gentle and unhurried.'], ['dragon', 'Dragon', 'The grumpy dragon, a villain with a deep voice.'], ['princess', 'Princess', 'A brave young princess, bright and excited.']],
  (c) => { assert.ok(c.narrator.roles.some((r) => ['kids', 'storyteller', 'narrator'].includes(r))); assert.ok(c.dragon.roles.includes('villain') || c.dragon.pitch === 'low'); assert.equal(c.princess.gender, 'female'); }],
  ['A code review', 'Review PR 412: the cache rewrite', [
    ['reviewer', 'Reviewer', 'Senior engineer reviewing the pull request, precise.'], ['security', 'Sec', 'Security auditor and skeptic, firm.'], ['author', 'Junior', 'Junior developer, the author of the PR.']],
  (c) => { assert.ok(c.reviewer.register.includes('technical')); assert.equal(c.author.age, 'young'); }],
  ['A legal review', 'Privacy policy legal review', [
    ['counsel', 'Counsel', 'Privacy lawyer: careful, authoritative.'], ['compliance', 'Compliance', 'Compliance officer, no-nonsense.'], ['product', 'Product', 'Product lead, casual and friendly.']],
  (c) => { assert.ok(c.counsel.roles.some((r) => ['lawyer', 'compliance', 'judge', 'advisor'].includes(r))); assert.ok(c.product.register.includes('conversational')); }],
  ['A sales role-play', 'Sales role-play: selling the Pro plan to a hospital', [
    ['rep', 'Rep', 'Energetic sales rep pitching the Pro plan.'], ['buyer', 'Buyer', 'Skeptical older procurement buyer at the hospital.'], ['coach', 'Coach', 'Sales coach giving warm feedback after each round.']],
  (c) => { assert.ok(c.rep.roles.includes('sales') || c.rep.energy === 'high'); assert.ok(c.coach.warmth === 'high'); }],
];
export const sampleCasts = [];
for (const provider of M.PROVIDERS) for (const [label, title, agents, check] of SAMPLES) {
  test(`B226 sample room (${provider}): ${label}`, () => {
    const { ctx } = room(`samples-${provider}`, title, agents.map(([id, name, instructions]) => ({ id, kind: 'agent', name, voice: 'auto', instructions, ...(provider === 'elevenlabs' ? { tts_model: 'eleven_v4_turbo' } : {}) })));
    M.castRoom(ctx, { quiet: true });
    const cast = Object.fromEntries(agents.map(([id]) => [id, byId(provider).get(voiceOf(ctx, id, provider))]));
    for (const [id, v] of Object.entries(cast)) assert.ok(v, `${id} cast`);
    assert.equal(new Set(Object.values(cast).map((v) => v.id)).size, agents.length, 'all distinct');
    assert.ok(new Set(Object.values(cast).map((v) => `${v.gender}|${v.accent}|${v.pitch}`)).size >= 2, 'easy to tell apart');
    check(cast);
    sampleCasts.push({ provider, room: label, cast: Object.fromEntries(Object.entries(cast).map(([id, v]) => [id, `${v.name} (${v.id})`])) });
    if (process.env.PRINT_CASTS) console.log(JSON.stringify(sampleCasts.at(-1)));
  });
}

// review fixes (17 Dec)
const G = 'gemini-3.8-flash-lite-tts';
const part = (ctx, id) => ctx.config.participants.find((p) => p.id === id);

test('B226 review: an explicit voice set after casting takes it back; the agent cast with it gets another', () => {
  const { ctx } = room('rev-explicit', 'Room', [{ id: 'neon', kind: 'agent', name: 'Neon', voice: 'auto' }, { id: 'bob', kind: 'agent', name: 'Bob', voice: 'auto' }]);
  M.castRoom(ctx); const neon = voiceOf(ctx, 'neon');
  part(ctx, 'bob').voice = neon; M.castRoom(ctx); // settings.set reloads, and the reload casts
  assert.equal(M.castVoiceOf(ctx, part(ctx, 'bob'), G), neon);
  assert.notEqual(M.castVoiceOf(ctx, part(ctx, 'neon'), G), neon, 'two speakers, one voice');
});

test('B226 review: an explicit voice in another case ("Autonoe") is still taken', () => {
  const { ctx } = room('rev-case', 'Room', [{ id: 'x', kind: 'agent', name: 'X', voice: 'Autonoe' }, { id: 'neon', kind: 'agent', name: 'Neon', voice: 'auto' }]);
  M.castRoom(ctx); assert.notEqual(voiceOf(ctx, 'neon'), 'autonoe');
});

test('B226 review: a changed voice_hint recasts, in this room and the next room of the project', () => {
  const gender = (id) => M.CATALOG.google.find((v) => v.id === id).gender;
  const { ctx } = room('rev-hint', 'Monday', [{ id: 'sam', kind: 'agent', name: 'Sam', voice_hint: 'calm male narrator' }]);
  M.castRoom(ctx); assert.equal(gender(voiceOf(ctx, 'sam')), 'male');
  part(ctx, 'sam').voice_hint = 'bright young woman'; M.castRoom(ctx);
  assert.equal(gender(voiceOf(ctx, 'sam')), 'female', 'mid-room');
  const next = room('rev-hint', 'Tuesday', [{ id: 'sam', kind: 'agent', name: 'Sam', voice_hint: 'bright young woman' }]); M.castRoom(next.ctx);
  assert.equal(voiceOf(next.ctx, 'sam'), voiceOf(ctx, 'sam'), 'the new hint\'s voice is the one remembered');
});

test('B226 review: a malformed voice-cast.json never stops casting, and is rewritten whole', async () => {
  const { RUNTIME_DIR } = await import('../server/config.mjs');
  const file = path.join(RUNTIME_DIR, 'voice-cast.json'); fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  for (const body of ['null', '[]', '{"rev-store":"x"}', '{"rev-store":{"google":"x"}}', '{"rev-store":{"google":{"a":5}}}', '{"__proto__":{"google":{"a":"puck"}}}', 'half{']) {
    fs.writeFileSync(file, body);
    const { ctx } = room('rev-store', `Room ${body.length}`, [{ id: 'a', kind: 'agent', name: 'A', voice: 'auto' }]);
    assert.doesNotThrow(() => M.castRoom(ctx), body);
    assert.ok(voiceOf(ctx, 'a'), body);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['rev-store'].google.a.voice, voiceOf(ctx, 'a'), body);
    assert.equal(({}).google, undefined, 'no prototype pollution');
  }
  assert.deepEqual(fs.readdirSync(RUNTIME_DIR).filter((f) => f.endsWith('.tmp')), [], 'no temp file left');
});

test('B226 review: a director with no voice of its own is cast too, so nobody else gets its voice', () => {
  const { ctx } = room('rev-director', 'Room', [{ id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: '' }, { id: 'w', kind: 'agent', name: 'Writer', voice_hint: 'warm thoughtful director' }]);
  M.castRoom(ctx);
  const d = M.castVoiceOf(ctx, part(ctx, 'director'), G);
  assert.ok(d, 'the director is cast'); assert.notEqual(voiceOf(ctx, 'w'), d);
});

test('B226 review: gender words match whole words only ("working" is no king, "princess" no prince), so a stated gender holds', () => {
  const genders = (t) => M.wantsOf(t).filter(([f]) => f === 'gender').map(([, v]) => v);
  assert.deepEqual(genders('Keep working, thinking and speaking; a daunting task'), []);
  assert.deepEqual(genders('A brave young princess'), ['female']);
  assert.deepEqual(genders('the old king and his grandmother'), ['female', 'male']);
  for (const provider of M.PROVIDERS) {
    const top = M.rank(provider, { id: 'ana', name: 'Ana', voice_hint: 'warm woman analyst', instructions: 'Keep working through the numbers, speaking plainly.' })[0].voice;
    assert.equal(top.gender, 'female', `${provider}: ${top.id}`);
  }
});

// ---------------------------------------------------------------- S17 review (Codex, 17 Dec)
test('S17 review: a first-format store entry (a voice, no hint) is re-ranked once the agent has a hint', async () => {
  const { RUNTIME_DIR } = await import('../server/config.mjs');
  const file = path.join(RUNTIME_DIR, 'voice-cast.json'); fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'rev-legacy': { google: { sam: 'puck' } } }));
  const gender = (id) => M.CATALOG.google.find((v) => v.id === id).gender;
  const { ctx } = room('rev-legacy', 'Room', [{ id: 'sam', kind: 'agent', name: 'Sam', voice_hint: 'bright young woman' }]);
  M.castRoom(ctx);
  assert.notEqual(voiceOf(ctx, 'sam'), 'puck'); assert.equal(gender(voiceOf(ctx, 'sam')), 'female');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['rev-legacy'].google.sam.hint, 'bright young woman');
  // with no hint, the first-format voice is still remembered
  fs.writeFileSync(file, JSON.stringify({ 'rev-legacy-2': { google: { sam: 'puck' } } }));
  const plain = room('rev-legacy-2', 'Room', [{ id: 'sam', kind: 'agent', name: 'Sam', voice: 'auto' }]); M.castRoom(plain.ctx);
  assert.equal(voiceOf(plain.ctx, 'sam'), 'puck');
});

test('S17 review: with no director-mode agent, the first agent (the speech path\'s director) is cast, never left on Claude\'s fallback voice', () => {
  const { ctx } = room('rev-fallback-director', 'Room', [{ id: 'lead', kind: 'agent', name: 'Lead' }, { id: 'x', kind: 'agent', name: 'X', voice: 'en-us-elio' }]);
  M.castRoom(ctx);
  const v = voiceOf(ctx, 'lead');
  assert.ok(v, 'the fallback director is cast'); assert.notEqual(v, 'en-us-elio');
  assert.equal(M.castVoiceOf(ctx, part(ctx, 'lead'), G), v);
});

test('S17 review: an explicit voice with spaces around it (" autonoe ") is reserved as rendered', () => {
  const { ctx } = room('rev-trim', 'Room', [{ id: 'x', kind: 'agent', name: 'X', voice: ' autonoe ' }, { id: 'neon', kind: 'agent', name: 'Neon', voice: 'auto' }]);
  M.castRoom(ctx); assert.notEqual(voiceOf(ctx, 'neon'), 'autonoe');
});

test('S17 review: a thin host\'s line rendered ahead is keyed by the voice it renders in, so a recast never replays the old voice', async () => {
  const { hostLineKey } = await import('../server/actions.mjs');
  const { ctx } = room('rev-host-key', 'Room', [], { host: { mode: 'thin' } });
  M.castRoom(ctx);
  const line = 'Yes, I hear you.';
  const before = hostLineKey(ctx, line); const hostVoice = voiceOf(ctx, 'voice');
  assert.ok(hostVoice && before.includes(`|${hostVoice}|`), before);
  ctx.config.participants.push({ id: 'z', kind: 'agent', name: 'Z', voice: hostVoice }); // another agent takes the host's cast voice
  M.castRoom(ctx);
  assert.notEqual(voiceOf(ctx, 'voice'), hostVoice, 'the host is recast');
  assert.notEqual(hostLineKey(ctx, line), before, 'its rendered-ahead line is not reused');
});
