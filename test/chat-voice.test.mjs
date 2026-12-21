// B59 (the chat fills with echoes) and B60 (agent clips quieter than the realtime voice), 10 Dec round 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatAnswer, stripPreamble, isInternalNote, sameWords } from '../server/chat-answer.mjs';
import { createTasks, goesOn, FRAGMENT_S } from '../server/tasks.mjs';
import { createBench } from '../server/bench.mjs';
import { agendaProgress } from '../app/src/lib/agenda-progress.ts';
import { clipGain, speechLevel, LiveLevel, TYPICAL_CLIP, dbToGain, DEFAULT_TARGET_DB, MAX_BOOST_DB, CEILING_DB } from '../app/src/lib/loudness.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 2000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const NAMES = ['Conn', 'Claude', 'Alpha', 'Neon'];
// the task Alpha got for "You please read aloud." during its walkthrough (Nic's screenshot, ~10:44)
const WALK_ASK = 'Nic said, during your walkthrough (step 2 of 4, showing http://localhost:4805/#/f/app-features/07-events): "You please read aloud."\n'
  + 'The walkthrough is paused on this step. Answer in one to three spoken sentences (room block "say"), then stop: it resumes when Nic says so.';

test('B59 chatAnswer: the screenshots\' echoes and notes leave nothing; a real answer is kept whole', () => {
  const o = { human: 'Nic', ask: WALK_ASK, names: NAMES };
  for (const note of ['For Neon (read aloud its work); Alpha holding.', 'Said Neon summary aloud', 'Alpha holding', 'Holding; Neon has it.', 'Handed to Neon.',
    'Answered aloud via room.say.', 'Neon is reading it aloud; I am standing by.', 'Addressed to Claude (t30); Alpha holding.', 'Done.', '']) {
    assert.equal(chatAnswer(note, o), '', note);
  }
  // the task's own text quoted back: gone, and the rest stays
  assert.equal(chatAnswer(`${WALK_ASK}\n\nThe events page lists every event with its date.`, o), 'The events page lists every event with its date.');
  assert.equal(chatAnswer('Answering Nic: "You please read aloud." The events page lists every event with its date.', o), 'The events page lists every event with its date.');
  assert.equal(chatAnswer('Answering Nic: "You please read aloud."\n\nThe events page lists every event.', o), 'The events page lists every event.');
  assert.equal(chatAnswer('**t7** The events page lists every event.', o), 'The events page lists every event.');
  assert.equal(chatAnswer('You asked: "what is on this page?" Three events, sorted by date.', o), 'Three events, sorted by date.');
  // answers that only look like notes are answers
  for (const real of ['For Q3, revenue grew 12% on two new venues.', 'The page shows three events, sorted by date.', 'I said it aloud: the events page lists every event.',
    'Neon found three competitors: Acme, Bolt and Cirrus; Acme is cheapest at $19.', 'Holding the price at $29 keeps the middle tier the default; I would not move it.']) {
    assert.equal(chatAnswer(real, o), real, real);
  }
  // Codex, round-4 review: real answers that open like a note were never posted
  for (const real of ['Done: the deck has 8 slides and the cover is new.', 'Holding the price at $29 keeps the middle tier the default.', 'Alpha has 8 slides ready.', 'For Neon the cap is 40 requests a minute.',
    'Parents want their messages read aloud.', 'No changes needed.', '> Refunds are available within 30 days.\n\nSource: policy.md']) {
    assert.equal(chatAnswer(real, o), real, real);
  }
  assert.equal(chatAnswer('> You please read aloud.\n\nThe events page lists every event.', o), 'The events page lists every event.', 'a quote of the ask still goes');
  assert.equal(stripPreamble('Nic asked: "read it" The list has nine rows.', { human: 'Nic' }), 'The list has nine rows.');
  assert.equal(stripPreamble('You asked: "read it" The list has nine rows.'), 'The list has nine rows.', 'the default human is You');
  assert.ok(isInternalNote('Passed it to Neon; standing by.', { names: NAMES }));
  assert.ok(!isInternalNote('Neon has nine rows of data that need a review before Friday, and the second row is wrong.', { names: NAMES }));
  assert.ok(sameWords('The events page lists every event.', 'The events page lists every event'));
  assert.ok(!sameWords('The events page lists every event. It also has filters, a map and a calendar export for each venue.', 'The events page lists every event.'));
});

function room({ now } = {}) {
  const events = []; const chat = []; const injects = []; const started = []; const cancelled = [];
  const people = [
    { id: 'human', kind: 'human', name: 'Nic' },
    { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', voice: 'coral' },
  ];
  const jobs = new Map();
  const ctx = {
    config: { participants: people, tasks: {}, brain: { runtime: 'claude-code' } },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: now || (() => Date.now()), live: () => true, requireLive() {},
    nameOf: (id) => people.find((p) => p.id === id)?.name || id,
    store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => events.push({ push: type, ...payload }), clients: new Set() },
    inject: (item, respond) => { injects.push({ text: item.content?.[0]?.text || '', respond }); },
    sysItem: (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] }),
    chatPost: (m) => {
      const msg = { time: new Date().toISOString(), id: m.id || `c${chat.length + 1}`, ...m };
      const i = chat.findIndex((x) => x.id === msg.id);
      if (msg.gone) { if (i >= 0) chat.splice(i, 1); } else if (i >= 0) chat[i] = msg; else chat.push(msg);
      return msg;
    },
    artifacts: { list: () => [] },
    agentSeen: new Map([['fable', Date.now()]]),
    jobs: { cancel: (id) => { cancelled.push(id); return true; }, get: (id) => jobs.get(id) || null },
  };
  return { ctx, events, chat, injects, started, cancelled, jobs };
}

test('B59: a live session\'s note posts no card; its words stay on the feed; the host is told to say nothing', async () => {
  const r = room();
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
  const { task } = await r.ctx.tasks.create({ to: 'fable', ask: WALK_ASK, title: 'Question at step 2', said: 'You please read aloud.', context: { walkthrough: 'w1', step: 2 } }, 'human');
  await r.ctx.tasks.accept(task.id, 'fable');
  await r.ctx.tasks.deliver(task.id, { summary: 'For Neon (read aloud its work); Alpha holding.' }, 'fable');
  assert.equal(r.chat.length, 0, 'no card in the chat');
  const line = r.events.find((e) => e.tag === 'TASK' && /delivered by Alpha/.test(e.text));
  assert.match(line.text, /its note, kept out of the chat: For Neon \(read aloud its work\); Alpha holding\./);
  const told = r.injects.at(-1);
  assert.equal(told.respond, 'no'); assert.match(told.text, /say nothing/);
  assert.doesNotMatch(told.text, /in the chat/);

  // a real answer from the live session: the answer alone, no quote of Nic, no task text
  const t2 = (await r.ctx.tasks.create({ to: 'fable', ask: WALK_ASK.replace('You please read aloud.', 'What does the map show?'), title: 'Question at step 2', said: 'What does the map show?', context: { walkthrough: 'w2' } }, 'human')).task;
  await r.ctx.tasks.deliver(t2.id, { summary: 'Answering Nic: "What does the map show?" Every venue with an event this month.' }, 'fable');
  assert.equal(r.chat.length, 1);
  assert.equal(r.chat[0].text, 'Every venue with an event this month.');
  assert.equal(r.chat[0].spoken, undefined);

  // said aloud with room.say first: B204, nothing in the chat (no quiet copy any more)
  const t3 = (await r.ctx.tasks.create({ to: 'fable', ask: 'Read the headline aloud.', said: 'Read the headline aloud.', context: { walkthrough: 'w3' } }, 'human')).task;
  await r.ctx.tasks.deliver(t3.id, { summary: 'Events this week: three, all in Paris.', aloud: true }, 'fable');
  assert.equal(r.chat.length, 1, 'a spoken delivery posts nothing');
});

test('B59, B204: a named agent\'s job answer said aloud withdraws its job card (nothing in the chat); a note withdraws the card', async () => {
  const r = room();
  let n = 0;
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => `j${++n}` });
  const floorAsk = 'Nic just said: "You please read aloud."\nAlpha handed you the floor. Answer Nic aloud, now.';
  const { task } = await r.ctx.tasks.create({ to: 'gemini', ask: floorAsk, title: 'Answering Nic: "You please read aloud."' }, 'fable');
  await until(() => r.ctx.tasks.get(task.id).owner === 'job:j1');
  r.chat.push({ id: 'job-j1', who: 'gemini', text: 'Answering Nic: "You please read aloud."', status: 'running', job: 'j1' }); // the job's running card
  const spoken = 'The events page lists every event, with its date and venue.';
  await r.ctx.tasks.deliver(task.id, { summary: `Answering Nic: "You please read aloud." ${spoken}`, aloud: true, plan: { plan: [{ say: spoken }] } }, 'job:j1');
  assert.equal(r.chat.length, 0, 'B204: the job card is withdrawn, no copy of the spoken words');
  assert.match(r.injects.at(-1).text, /saying it aloud in its own voice\. Say nothing about it/);

  // a written answer longer than what was said: the answer, as an ordinary card
  const t2 = (await r.ctx.tasks.create({ to: 'gemini', ask: 'Compare the tiers.', title: 'Comparing the tiers' }, 'fable')).task;
  await until(() => r.ctx.tasks.get(t2.id).owner === 'job:j2');
  const long = 'Three tiers. Basic at $9 has no export; Pro at $29 adds export and SSO; Team at $79 adds seats and audit logs.';
  await r.ctx.tasks.deliver(t2.id, { summary: long, aloud: true, plan: { plan: [{ say: 'Three tiers; the details are in the chat.' }] } }, 'job:j2');
  const c2 = r.chat.find((m) => m.id === 'job-j2');
  assert.equal(c2.text, long); assert.equal(c2.spoken, undefined);

  // a note only: the job card goes, nothing replaces it
  const t3 = (await r.ctx.tasks.create({ to: 'gemini', ask: 'Anything to add?', title: 'Anything to add' }, 'fable')).task;
  await until(() => r.ctx.tasks.get(t3.id).owner === 'job:j3');
  r.chat.push({ id: 'job-j3', who: 'gemini', text: 'Anything to add', status: 'running', job: 'j3' });
  await r.ctx.tasks.deliver(t3.id, { summary: 'Nothing to add; Alpha holding.' }, 'job:j3');
  assert.equal(r.chat.find((m) => m.id === 'job-j3'), undefined);
  assert.ok(r.events.some((e) => e.tag === 'CHAT' && e.data?.msg?.gone && e.data.msg.id === 'job-j3'), 'the withdrawal rides on an event (the chat is rebuilt from them)');
});

test('B59: the human\'s fragments seconds apart are one task; a job that took the first is restarted with the whole ask', async () => {
  let t = Date.now();
  const r = room({ now: () => t });
  let n = 0;
  const asks = [];
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (task) => { asks.push(r.ctx.tasks.askOf(task)); return `j${++n}`; } });
  const ask = (text, step = 2) => `Nic said, during your walkthrough (step ${step} of 4): "${text}"\nThe walkthrough is paused on this step. Answer in one to three spoken sentences.`;
  // to Alpha's live session (attached): it waits for Alpha; the second fragment joins it
  const a = await r.ctx.tasks.create({ to: 'fable', ask: ask('You please'), title: 'Question at step 2', said: 'You please', context: { walkthrough: 'w1' } }, 'human');
  t += 3000;
  const b = await r.ctx.tasks.create({ to: 'fable', ask: ask('read aloud.'), title: 'Question at step 2', said: 'read aloud.', context: { walkthrough: 'w1' } }, 'human');
  assert.equal(b.routed, 'merged'); assert.equal(b.task.id, a.task.id);
  assert.match(r.ctx.tasks.askOf(b.task), /"You please read aloud\."/);
  assert.equal(r.ctx.tasks.list().filter((x) => x.to === 'fable').length, 1);
  assert.ok(r.events.some((e) => e.tag === 'TASK' && /went on \(one task, not a new one\): "read aloud\."/.test(e.text)), 'Alpha sees the merge on its feed');
  // past the window: a new task
  t += (FRAGMENT_S + 1) * 1000;
  const c = await r.ctx.tasks.create({ to: 'fable', ask: ask('And the map?'), said: 'And the map?', context: { walkthrough: 'w1' } }, 'human');
  assert.notEqual(c.task.id, a.task.id);
  // a typed message never merges, nor does someone else's hand-off
  const d = await r.ctx.tasks.create({ to: 'fable', ask: 'And the legend?', addressedTurn: 'chat:c9' }, 'human');
  assert.notEqual(d.task.id, c.task.id);

  // Neon (no live session): a job takes the first fragment at once; the second restarts it with both
  const e = await r.ctx.tasks.create({ to: 'gemini', ask: ask('what is'), said: 'what is', context: { walkthrough: 'w2' } }, 'human');
  await until(() => asks.length === 1);
  r.jobs.set('j1', { spec: {} });
  t += 2000;
  const f = await r.ctx.tasks.create({ to: 'gemini', ask: ask('on this page?'), said: 'on this page?', context: { walkthrough: 'w2' } }, 'human');
  assert.equal(f.task.id, e.task.id);
  assert.deepEqual(r.cancelled, ['j1']); assert.equal(r.jobs.get('j1').spec.silent, true, 'the stopped job posts no "Stopped" card');
  await until(() => asks.length === 2);
  assert.match(asks[1], /"what is on this page\?"/);
  assert.equal(r.ctx.tasks.get(e.task.id).owner, 'job:j2');
  // the first job's late answer is dropped: it no longer owns the task (tasks.mjs fallback)
  r.ctx.config.tasks.fragment_merge_s = 0;
  const g = await r.ctx.tasks.create({ to: 'fable', ask: ask('x y z'), said: 'x y z', context: { walkthrough: 'w1' } }, 'human');
  const h = await r.ctx.tasks.create({ to: 'fable', ask: ask('x y z w'), said: 'x y z w', context: { walkthrough: 'w1' } }, 'human');
  assert.notEqual(g.task.id, h.task.id, 'fragment_merge_s: 0 turns it off');
});

// Neon, round-4 review: the second half of an ask, after a pause, names nobody and Conn answered it
test('B59: "...specifically desktop versus mobile web" joins the ask to Neon; a new request, a question or a late turn stays with the host', async () => {
  let t = Date.now();
  const r = room({ now: () => t });
  let n = 0;
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => `j${++n}` });
  const { task } = await r.ctx.tasks.create({ to: 'gemini', ask: 'check the Q3 numbers...', addressedTurn: 'stt:i1' }, 'human');
  r.jobs.set('j1', { spec: {} });
  t += 3000;
  for (const own of ['Can you open the notes?', 'And can you add ten minutes?', 'What time is it?', 'Conn, specifically the second one.', 'Okay, this is great.', "For the agenda, park pricing."]) {
    assert.equal(await r.ctx.tasks.goOn(own), null, own);
  }
  const joined = await r.ctx.tasks.goOn('...specifically desktop versus mobile web.');
  assert.equal(joined.task.id, task.id);
  assert.equal(r.ctx.tasks.askOf(task), 'check the Q3 numbers... ...specifically desktop versus mobile web.');
  assert.deepEqual(r.cancelled, ['j1'], 'its job starts again with the whole ask');
  assert.match(r.injects.at(-1).text, /joined it\. They were not for you: say nothing/);
  t += (FRAGMENT_S + 1) * 1000;
  assert.equal(await r.ctx.tasks.goOn('specifically the second row'), null, 'past the window');
  // the round 4 replay: the transcriber closed the half sentence with "?" and the rest landed 11.5 s later, but Nic spoke on after 0.7 s
  const [half, rest] = ['In two sentences, what should a school app show parents first?', 'On the home screen, when a child is behind in math.'];
  const second = (await r.ctx.tasks.create({ to: 'gemini', ask: half, addressedTurn: 'stt:i2' }, 'human')).task;
  const start = { at: t + 100, gap: 700 };
  t += 11_500;
  assert.equal(await r.ctx.tasks.goOn('Can you open the notes?', start), null, 'a request stays with the host, however soon');
  assert.equal(await r.ctx.tasks.goOn(rest, { ...start, gap: 4000 }), null, 'after a real pause the wording decides');
  assert.equal((await r.ctx.tasks.goOn(rest, start)).task.id, second.id);
  assert.ok(goesOn('check the numbers for', 'Desktop and mobile web.')); assert.ok(!goesOn('Check the numbers.', 'Desktop and mobile web.'));
});

// a named agent runs one job at a time: Neon's unasked bench job held up Nic's direct question
test("B41: the human's ask stops Neon's bench job, which would make it wait; jobs that run side by side go on", async () => {
  const r = room();
  let n = 0;
  r.ctx.bench = createBench(r.ctx);
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (task) => { const id = `j${++n}`; r.jobs.set(id, { spec: task.to === 'gemini' ? { memory: { key: 'gemini' } } : {} }); return id; } });
  const bench = (to) => r.ctx.tasks.create({ to, ask: 'bench work', title: 'Reviewing the frames', context: { bench: 'b1' } }, 'voice');
  const neon = (await bench('gemini')).task; const claude = (await bench('director')).task;
  const ask = (await r.ctx.tasks.create({ to: 'gemini', ask: 'Does that number match the doc?' }, 'human')).task;
  await r.ctx.tasks.create({ to: 'director', ask: 'And this one?' }, 'human');
  await until(() => r.ctx.tasks.get(neon.id).status === 'cancelled');
  assert.deepEqual(r.cancelled, ['j1']);
  assert.equal(r.ctx.tasks.get(ask.id).status, 'working'); assert.equal(r.ctx.tasks.get(claude.id).status, 'working');
});

// ---------- B60: loudness matching for the agents' clips ----------
const tone = (amp, seconds = 1, rate = 24000, silence = 0.5) => {
  const n = Math.round(rate * (seconds + silence));
  const a = new Float32Array(n);
  for (let i = 0; i < rate * seconds; i++) a[i] = amp * Math.sin((2 * Math.PI * 220 * i) / rate);
  return a;
};

test('B60: a clip\'s speech level ignores its silence; the gain meets the target, clamped and never clipping', () => {
  const rate = 24000;
  // a sine at amplitude A has RMS A / sqrt(2): -20 dBFS RMS is amplitude 0.1414
  const quiet = speechLevel([tone(0.1414 / 4)], rate); // 12 dB under
  assert.ok(Math.abs(quiet.speechDb - -32) < 0.3, `speech level ${quiet.speechDb}`);
  assert.ok(Math.abs(quiet.peakDb - (20 * Math.log10(0.1414 / 4))) < 0.1);
  // half a second of silence after the speech does not pull the level down
  assert.ok(Math.abs(speechLevel([tone(0.1414 / 4, 1, rate, 0)], rate).speechDb - quiet.speechDb) < 0.3);

  // the clip comes up to the realtime voice's level
  const g = clipGain({ speechDb: -30, peakDb: -12 }, -20);
  assert.ok(Math.abs(20 * Math.log10(g) - 10) < 1e-9, 'a clip 10 dB under is raised 10 dB');
  // a loud clip comes down
  assert.ok(Math.abs(20 * Math.log10(clipGain({ speechDb: -14, peakDb: -3 }, -20)) - -6) < 1e-9);
  // never past the ceiling: a peak at -4 dBFS can rise 3 dB at most, whatever the target asks
  assert.ok(Math.abs(20 * Math.log10(clipGain({ speechDb: -30, peakDb: -4 }, -20)) - (CEILING_DB - -4)) < 1e-9);
  // never more than MAX_BOOST_DB (a near-silent clip is not blown up)
  assert.ok(Math.abs(20 * Math.log10(clipGain({ speechDb: -60, peakDb: -40 }, -20)) - MAX_BOOST_DB) < 1e-9);
  // unmeasured: as it is
  for (const x of [null, undefined, { speechDb: -Infinity, peakDb: -Infinity }]) assert.equal(clipGain(x, -20), 1);
  assert.equal(dbToGain(0), 1);

  // the measured clip, after its gain, sits at the target (within the clamp)
  const clip = tone(0.1414 / 4);
  const gain = clipGain(speechLevel([clip], rate), -20);
  const after = speechLevel([clip.map((v) => v * gain)], rate);
  assert.ok(Math.abs(after.speechDb - -20) < 0.3, `after gain ${after.speechDb}`);
  assert.ok(after.peakDb <= CEILING_DB + 1e-9);
});

test('B60: the live meter learns the realtime voice\'s level from its speech, not its silences', () => {
  const live = new LiveLevel(2400, 60);
  assert.equal(live.db(), DEFAULT_TARGET_DB, 'nothing heard yet: the default target');
  const frame = (amp) => { const f = new Float32Array(512); for (let i = 0; i < 512; i++) f[i] = amp * Math.sin((2 * Math.PI * 220 * i) / 48000); return f; };
  for (let i = 0; i < 100; i++) { live.add(frame(0.1414 * 2)); live.add(new Float32Array(512)); } // -14 dBFS speech, silence between
  assert.equal(live.frames, 100, 'silence is not counted');
  assert.ok(Math.abs(live.db() - -14) < 0.5, `live level ${live.db()}`);
  // and a clip is matched to it
  assert.ok(Math.abs(20 * Math.log10(clipGain({ speechDb: -24, peakDb: -15 }, live.db())) - 10) < 0.5);
});

test('B66: a voice not measured yet starts within 2 dB of its own level, so the late glide is small', () => {
  const db = (level) => 20 * Math.log10(clipGain(level, -18, { ceilingDb: 2 }));
  for (const speechDb of [-21.5, -25.4]) assert.ok(Math.abs(db(TYPICAL_CLIP) - db({ speechDb, peakDb: -8 })) <= 2, `from ${speechDb}`); // the range measured on 10 Dec
});

// B70: "2/4" in the bar and "1 of 5 done" in the list were the same agenda
test('B70: the agenda has one count: parked topics never weigh on it and are named apart', () => {
  const of = (...s) => agendaProgress(s.map((status) => ({ status })));
  assert.equal(of('done', 'now', 'next', 'next', 'parked').full, '1 of 4 done · 1 parked');
  assert.equal(of('done', 'now', 'next', 'next', 'parked').short, '1 of 4 done');
  assert.equal(of('done', 'done').full, 'All done'); assert.equal(of('done', 'parked').full, 'All done · 1 parked');
  assert.equal(of('parked', 'parked').short, '2 parked'); assert.equal(of('now').full, '0 of 1 done');
});
