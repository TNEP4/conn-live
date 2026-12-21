// S15, the 17 Dec test 3 (docs/backlog.md B195 to B201): the room's UI.
// - B195: a burst from one agent is one still bubble with a "+N", never a bubble replaced line after line.
// - B196: the mention tag's orb is 1em and centred on the text line (composer and chat share AgentTag).
// - B197: Conn's caption carries its orb, name and its own blue, like any agent's; only the human's has no tag.
// - B198: another member speaking: Conn's orb shows nothing under it.
// - B199: no unread indicator at all (Nic, 17 Dec: the bubble and the orb states are enough).
// - B200: a card for an ask the human made shows no tool rows in the chat.
// - B201: a card that becomes its answer moves to its post time, in the app and on the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s15-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const B = await import('../app/src/lib/chat-bubbles.ts');
const L = await import('../app/src/lib/chat-list.ts');
const S15 = await import('../app/src/lib/status-label.ts');
const A = await import('../server/chat-answer.mjs');
const { startServer } = await import('../server/index.mjs');

const src = (f) => fs.readFileSync(path.join(ROOT, 'app/src', f), 'utf8');
const msg = (o) => ({ id: 'c1', who: 'neon', text: 'Three plans read best.', ...o });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }

/* ------------------------------------------------------------------ B195: a burst */

/** the room as lib/bubbles.ts offerBubble runs it: a burst line joins, else the line is admitted */
const offer = (list, m, now) => { const b = B.makeBubble(m, now); return B.join(list, b, now) ?? B.admit(list, b).list; };

test('B195: seven lines from one agent in 2 s are one bubble: its first words, its place, +6; nothing re-rendered but the count', () => {
  let list = [];
  const first = offer(list, msg({ id: 'n0', text: 'Three plans read best on the pricing page.' }), 1000);
  list = first;
  for (let i = 1; i < 7; i++) list = offer(list, msg({ id: `n${i}`, text: `Line ${i}.` }), 1000 + i * 300);
  assert.equal(list.length, 1, 'one bubble, never a pile');
  const b = list[0];
  assert.equal(b.id, 'n0', 'the same bubble (same key: React never remounts it, so it never blinks)');
  assert.equal(b.text, first[0].text, 'its words do not change: its size and place do not either');
  assert.equal(b.count, 6, '+6, the rest are in the chat');
  assert.ok(b.until >= 1000 + 6 * 300 + B.BUBBLE_MS, 'it stays a short line\'s time after the newest line');
  assert.ok(b.ms > first[0].ms && b.ms - (b.until - first[0].until) === first[0].ms, 'its time line grows with it');
});

test('B195: after a pause the next line is a bubble of its own; other speakers keep their own lanes; a private thread is apart', () => {
  let list = offer([], msg({ id: 'n0' }), 0);
  list = offer(list, msg({ id: 'd0', who: 'director', text: 'Claude here.' }), 200);
  list = offer(list, msg({ id: 'n1' }), 400);
  assert.deepEqual(list.map((b) => [b.id, b.count ?? 0]), [['n0', 1], ['d0', 0]], 'Neon\'s burst joined; Claude\'s bubble untouched');
  list = offer(list, msg({ id: 'n2', text: 'A new thought.' }), 400 + B.BURST_MS);
  assert.deepEqual(list.map((b) => b.id), ['d0', 'n2'], 'a line after a pause replaces it (one bubble per orb, as before)');
  assert.equal(list[1].count, undefined);
  // a line while its bubble fades is a new bubble, never a count on a leaving one
  const leaving = [{ ...B.makeBubble(msg({ id: 'n3' }), 0), leaving: true }];
  assert.equal(B.join(leaving, B.makeBubble(msg({ id: 'n4' }), 100), 100), null);
  // a private line and a room line from the same agent never share a bubble (Open in chat goes to one thread)
  const room = [B.makeBubble(msg({ id: 'r1' }), 0)];
  assert.equal(B.join(room, B.makeBubble(msg({ id: 'p1', private: true }), 100), 100), null);
});

test('B195: an upsert of a burst\'s first line keeps its count and its clock, so the next line still joins', () => {
  let list = offer([], msg({ id: 'n0', text: 'First.' }), 0);
  list = offer(list, msg({ id: 'n1', text: 'Second.' }), 500);
  assert.equal(list[0].count, 1);
  list = B.retext(list, msg({ id: 'n0', text: 'First, corrected.' }));
  assert.equal(list[0].text, 'First, corrected.');
  assert.equal(list[0].count, 1, 'the count stays');
  assert.equal(list[0].last, 500, 'and when its newest line came');
  list = offer(list, msg({ id: 'n2', text: 'Third.' }), 900);
  assert.deepEqual(list.map((b) => [b.id, b.count]), [['n0', 2]], 'joined, not replaced');
});

test('B195: the bubble shows the count without moving: a "+N" in its name row, the words and their clamp unchanged', () => {
  const t = src('components/chat-bubbles.tsx');
  assert.match(t, /data-bubble-more=\{b\.count \|\| undefined\}/);
  assert.match(t, /w-\[2\.5em\] shrink-0 text-right/, 'its room is there from the first render: a count never widens the bubble');
  assert.match(t, /!b\.count && "invisible"/);
  assert.match(src('lib/bubbles.ts'), /join\(state\.bubbles, b, now\) \?\? admit\(state\.bubbles, b\)\.list/);
});

/* ------------------------------------------------------------------ B199: no dot, a count */

test('B199: no unread indicator at all (Nic, 17 Dec): no dot on the orbs, no count on the Chat tab or the View menu', () => {
  const t = src('components/chat-bubbles.tsx');
  assert.doesNotMatch(t, /data-unread-dot|ChatUnread|data-chat-unread/);
  assert.doesNotMatch(src('lib/bubbles.ts'), /unread:|bumpUnread/, 'no store behind it');
  assert.doesNotMatch(src('lib/notify.ts'), /unread/i, 'no logic behind it');
  assert.doesNotMatch(src('lib/chat-list.ts'), /unreadLine/);
  for (const f of ['components/panel.tsx', 'components/viewmenu.tsx']) assert.doesNotMatch(src(f), /unread/i, f);
});

/* ------------------------------------------------------------------ B196: the mention orb */

test('B196: the mention tag is a baseline row with a 1em orb centred on the line, the same tag in the composer and the chat', () => {
  const p = src('components/primitives.tsx');
  const tag = p.slice(p.indexOf('export function AgentTag'), p.indexOf('/** A participant\'s avatar'));
  assert.match(tag, /inline-flex items-baseline/, 'its baseline is its name\'s: it sits on the line like a word');
  assert.match(tag, /size-\[1em\] shrink-0 self-center/, 'the orb is 1em and centred on the line');
  assert.doesNotMatch(tag, /align-\[-0\.12em\]/, 'no hand-tuned nudge');
  const c = src('components/chat.tsx');
  assert.match(c, /<AgentTag who=\{String\(token\.value\)\}/, 'the composer\'s token');
  assert.match(c, /if \(m\) return <AgentTag who=\{m\.id\} \/>/, 'a posted line\'s @name');
});

/* ------------------------------------------------------------------ B197, B198: captions and Conn's line */

test('B197: every voice but the human\'s wears its tag on the caption; Conn\'s in its own blue (ink of its roster colour)', () => {
  const c = src('components/call.tsx');
  assert.match(c, /const tagged = \(t: CaptionTurn \| undefined, human: string\) => !!t && t\.who !== human;/);
  assert.match(c, /who === ids\.host \? ink\(m\.color\) : nameColor\(m, false, dark\)/, 'Conn: var(--voice) made readable, not its pale glass text');
  // B227 (S17): more air under the tag; B339 (S25) took about half of it back (mb-1, mb-0.5 small)
  assert.match(c, /\{tagged\(current, human\) && <div key=\{`tag:\$\{current\.who\}`\} className=\{cn\("m-fade", big \? "mb-1" : "mb-0\.5"\)\} data-caption-tag-row=""><CaptionTag who=\{current\.who\} small=\{!big\} still=\{phase === 2\} \/>/);
  // B227 (S17) dropped the line before the caption: the human's last line is corrected in the chat (test/s17-ui.test.mjs)
  assert.doesNotMatch(c, /<Previous\b/);
  assert.match(c, /tagged\(turn, human\) && \(/, 'the floating caption too');
  assert.match(c, /\{still \? <span aria-hidden className="shrink-0" style=\{\{ width: size, height: size \}\} \/> : <MiniOrb/, 'a faded caption\'s orb stops drawing, its place kept');
  assert.match(c, /<FloatingWords key=\{turn\.id\} turn=\{turn\} still=\{phase === 2\} \/>/);
  assert.doesNotMatch(c, /AloudTag|isAloud/);
});

test('B198: Conn\'s line shows only Conn\'s and the human\'s status, never another member\'s', () => {
  const ids = { host: 'voice', human: 'human' };
  assert.equal(S15.hostOwnsStatus('voice', ids), true, 'Conn speaking, thinking, quiet');
  assert.equal(S15.hostOwnsStatus('human', ids), true, 'listening, muted');
  assert.equal(S15.hostOwnsStatus(null, ids), true);
  assert.equal(S15.hostOwnsStatus('neon', ids), false, 'Neon speaking: under Neon\'s orb only');
  assert.equal(S15.hostOwnsStatus('director', ids), false, 'the director aloud or holding the floor');
  const c = src('components/call.tsx');
  assert.match(c, /<HostStatusLine className="mt-0\.5 h-4 text-\[12px\]" own \/>/, 'under Conn\'s orb');
  assert.match(c, /if \(own && !watching && !hostOwnsStatus\(whoId, ids\)\)/);
  assert.match(src('components/phone.tsx'), /<HostStatusLine className="text-\[16px\]"/, 'the phone\'s one status line still names whoever speaks');
});

test('B198: the floor holder shows it on its own orb before it speaks (Conn\'s line is blank)', async () => {
  const C = await import('../app/src/lib/crew.ts');
  const now = Date.now();
  const members = [{ id: 'director', director: true }, { id: 'neon' }];
  const st = C.crewStates({ members, events: [], tasks: [], floorHolder: 'neon', now });
  assert.equal(st.get('neon').state, 'thinking'); assert.equal(st.get('neon').note, C.FLOOR_NOTE);
  assert.equal(st.get('director').state, 'idle', 'the others unchanged');
  assert.equal(C.crewStates({ members, events: [], tasks: [], floorHolder: 'neon', speakingId: 'neon', now }).get('neon').state, 'speaking', 'once it speaks, it says Speaking');
  assert.match(src('components/crew.tsx'), /speakingId,\n          floorHolder,/);
});

/* ------------------------------------------------------------------ B200, B201: the chat list */

test('B201: a card that turns into its answer moves to its post time; updates while it runs stay in place', () => {
  const ask = { id: 'c-ask', who: 'human', text: 'Neon, Notion team price?' };
  let list = [ask, { id: 'job-j9', who: 'neon', job: 'j9', status: 'running', text: 'Working on: Notion' }, { id: 'c-dir', who: 'director', text: 'Meanwhile.' }];
  const step = L.placeChat(list, { ...list[1], steps: [{ label: 'web: notion', state: 'running' }] });
  assert.deepEqual(step.map((m) => m.id), ['c-ask', 'job-j9', 'c-dir'], 'a step: in place, no jumping');
  list = L.placeChat(step, { id: 'job-j9', who: 'neon', job: 'j9', status: 'done', text: 'Plus is $10.' });
  assert.deepEqual(list.map((m) => m.id), ['c-ask', 'c-dir', 'job-j9'], 'the answer reads after the line posted before it');
  const again = L.placeChat(list, { id: 'job-j9', who: 'neon', job: 'j9', status: 'done', text: 'Plus is $10 a seat.' });
  assert.deepEqual(again.map((m) => m.id), ['c-ask', 'c-dir', 'job-j9'], 'done to done: in place');
  assert.deepEqual(L.placeChat(list, { id: 'job-j9', gone: true }).map((m) => m.id), ['c-ask', 'c-dir'], 'B59: withdrawn');
  const same = L.placeChat(list, { id: 'zz', gone: true });
  assert.equal(same, list, 'nothing to withdraw: the same list');
  // a named agent: its job card turns into "Done: ..." (a placeholder) when the job ends; the task's answer replaces it
  // after its result has landed, and lines can come in between
  let named = [{ id: 'job-j7', who: 'neon', job: 'j7', status: 'running', text: 'Working on: y' }];
  named = L.placeChat(named, { id: 'job-j7', who: 'neon', job: 'j7', status: 'done', placeholder: true, text: 'Done: y' });
  named = L.placeChat(named, { id: 'c-mid', who: 'director', text: 'In between.' });
  named = L.placeChat(named, { id: 'job-j7', who: 'neon', task: 't7', status: 'done', text: 'The answer.' });
  assert.deepEqual(named.map((m) => m.id), ['c-mid', 'job-j7'], 'the answer reads after the line posted before it');
  const old = [{ id: 'job-j8', who: 'neon', job: 'j8', status: 'done', text: 'Done: z' }, { id: 'c2', who: 'director', text: 'x' }];
  assert.deepEqual(L.placeChat(old, { id: 'job-j8', who: 'neon', task: 't8', status: 'done', text: 'Answer.' }).map((m) => m.id), ['c2', 'job-j8'], 'a card from before the flag: a job card answered by its task');
  assert.equal(A.answerSettles({ job: 'j', status: 'done', placeholder: true }, { task: 't', status: 'done' }), true, 'the server agrees');
  assert.equal(A.answerSettles({ job: 'j', status: 'running' }, { job: 'j', status: 'done', placeholder: true }), false, 'a placeholder is no answer');
  assert.equal(A.answerSettles({ status: 'queued' }, { status: 'failed' }), true);
  assert.equal(A.answerSettles(undefined, { status: 'done' }), false);
  assert.match(src('lib/store.ts'), /const chat = placeChat\(s\.chat, msg\);/);
});

test('B200: a card for an ask the human made shows no tool rows; others keep them', () => {
  const steps = [{ label: 'shell: /bin/zsh -lc cat ~/.codex/conn-live-agent.md', state: 'done' }];
  assert.equal(L.toolRowsShown({ id: 'a', steps, asked: 'human' }), false);
  assert.equal(L.toolRowsShown({ id: 'b', steps }), true, 'the director\'s own work keeps its trace');
  assert.equal(L.toolRowsShown({ id: 'c', steps: [] }), false);
  const ctx = { humanId: 'human', config: { participants: [{ id: 'human', kind: 'human' }, { id: 'voice', kind: 'voice' }, { id: 'director', kind: 'agent' }] } };
  assert.equal(A.humanAsk(ctx, 'human'), true, 'typed in the chat');
  assert.equal(A.humanAsk(ctx, 'voice'), true, 'said aloud, handed on by the voice');
  assert.equal(A.humanAsk(ctx, 'director'), false);
  assert.equal((src('components/chat.tsx').match(/toolRowsShown\(m\) && <Steps/g) || []).length, 2, 'both message kinds');
});

/* ------------------------------------------------------------------ the server, live */

let S; let ctx;
const CONFIG = { title: 'S15 room', participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] };
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4980 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B201 server: the chat list (what a reload gets) puts a card at its answer\'s post time', () => {
  ctx.chatPost({ id: 'job-s1', who: 'director', via: 'chat', job: 's1', status: 'running', text: 'Working on: x', steps: [] }, { persist: false });
  ctx.chatPost({ who: 'director', via: 'chat', text: 'A line in between.' });
  ctx.chatPost({ id: 'job-s1', who: 'director', via: 'chat', job: 's1', status: 'running', text: 'Working on: x', steps: [{ label: 'Read: a', state: 'running' }] }, { persist: false });
  const mid = ctx.chatList().map((m) => m.id);
  assert.ok(mid.indexOf('job-s1') < mid.length - 1, 'a running update stays where it was');
  ctx.chatPost({ id: 'job-s1', who: 'director', via: 'chat', job: 's1', status: 'done', text: 'The answer.' });
  assert.equal(ctx.chatList().at(-1).id, 'job-s1', 'the answer is last');
});

test('B201 server: the replay of the events puts a task\'s answer after the lines posted while its result landed', async () => {
  ctx.chatPost({ id: 'job-r1', who: 'director', via: 'chat', job: 'r1', status: 'running', text: 'Working on: r', steps: [] }, { persist: false });
  const ph = ctx.chatPost({ id: 'job-r1', who: 'director', via: 'chat', job: 'r1', status: 'done', placeholder: true, text: 'Done: r', steps: [] }, { persist: false });
  ctx.bus.emit('director', 'JOB=', 'r1 done', { data: { job: 'r1', msg: ph } });
  const mid = ctx.chatPost({ who: 'director', via: 'chat', text: 'Posted while r landed.' });
  ctx.bus.emit('director', 'CHAT', 'Claude: Posted while r landed.', { data: { msg: mid } });
  const ans = ctx.chatPost({ id: 'job-r1', who: 'director', via: 'chat', task: 't-r', status: 'done', text: 'The r answer.' });
  ctx.bus.emit('director', 'CHAT', 'Claude: The r answer.', { data: { msg: ans } });
  const ids = ctx.chatList().map((m) => m.id);
  assert.ok(ids.indexOf('job-r1') > ids.indexOf(mid.id), 'live: after it');
  // a restart rebuilds the chat from the events
  await S.close(); S = null;
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4980 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  const again = ctx.chatList().map((m) => m.id);
  assert.ok(again.includes('job-r1') && again.indexOf('job-r1') > again.indexOf(mid.id), `replayed: after it (${again.join(', ')})`);
});

test('B200 server: a job the human asked for posts its card marked asked: human; the director\'s own is not', async () => {
  const mine = ctx.jobs.start({ runtime: 'claude-code', by: 'human', agent: 'director', task: 'what is in the brief', prompt: 'read the brief' });
  const own = ctx.jobs.start({ runtime: 'claude-code', by: 'director', agent: 'director', task: 'tidy the notes', prompt: 'tidy' });
  const card = (id) => ctx.chatList().find((m) => m.id === `job-${id}`);
  await until(() => card(mine) && card(own));
  assert.equal(card(mine).asked, 'human');
  assert.equal(card(own).asked, undefined);
  assert.match(fs.readFileSync(path.join(ROOT, 'server/jobs.mjs'), 'utf8'), /const placeholder = job\.status === 'done' && !!job\.spec\.taskId;/, 'a task\'s "Done: ..." card is flagged');
  await until(() => !['queued', 'running'].includes(card(mine).status) && !['queued', 'running'].includes(card(own).status), 20000).catch(() => {});
});
