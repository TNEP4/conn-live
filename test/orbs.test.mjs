// B76: who an orb is (its colour and mark), and the words of a chat line in the transcript (B72). Pure, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOOK, ORB, hueOf, lookOf, markOf, textOf, textOfHue } from '../app/src/lib/orb-look.ts';
import { contrast } from '../app/src/lib/contrast.ts';
import { pieces, plainText } from '../app/src/lib/inline-marks.ts';
import { crewStates } from '../app/src/lib/crew.ts';

const m = (o) => ({ id: 'x', name: 'X', avatar: 'initial', kind: 'agent', color: '#888888', ...o });

test('B76: every member gets its own mark: a known logo, a built-in one, else its letter', () => {
  assert.equal(markOf(m({ id: 'voice', name: 'Conn' }), true), 'conn');
  assert.equal(markOf(m({ id: 'fable', name: 'Alpha', avatar: '', runtime: 'claude-code' })), 'letter:A', 'no built-in look for a name: its letter');
  assert.equal(markOf(m({ id: 'alpha', name: 'Alpha', avatar: 'img:alpha.svg', runtime: 'claude-code' })), 'img:alpha.svg', 'an agent\'s own mark comes first (15 Dec: an agent chose its own colour and logo)');
  // B265 (Test 6): an agent on Antigravity wears Antigravity's own mark, logo:gemini (its old stand-in) included
  assert.equal(markOf(m({ id: 'gemini', name: 'Neon', avatar: 'logo:gemini', runtime: 'antigravity' })), 'logo:antigravity');
  assert.equal(markOf(m({ id: 'director', name: 'Claude', mode: 'director' })), 'claude');
  assert.equal(markOf(m({ id: 'h', name: 'Hermes', avatar: 'logo:hermes', runtime: 'hermes' })), 'logo:hermes');
  assert.equal(markOf(m({ name: 'Scout' })), 'letter:S');
  assert.equal(markOf(m({ name: 'Scout', avatar: 'glyph:z' })), 'letter:Z');
  // 12 Dec: each agent wears its own identity; the Claude mark is the director's
  assert.equal(markOf(m({ id: 'planner', name: 'Planner', runtime: 'claude-code', model: 'claude-opus-5-5' })), 'letter:P', 'a Claude Code agent is not "Claude"');
  assert.equal(markOf(m({ id: 'planner', name: 'Planner', runtime: 'claude-code', avatar: 'img:planner.svg' })), 'img:planner.svg', 'its own mark from the room assets');
  assert.equal(markOf(m({ id: 'x', name: 'X', avatar: 'img:../x.svg' })), 'letter:X', 'never a path out of assets');
  assert.equal(markOf(m({ id: 'codex', name: 'Codex', runtime: 'codex', model: 'gpt-6.3-astra' })), 'logo:codex', 'Codex wears the Codex mark');
  assert.equal(markOf(m({ id: 'helper', name: 'Helper', runtime: 'claude-code', avatar: 'logo:claude' })), 'claude', 'an agent may ask for the Claude mark');
});

test('B76, B75: names read on both themes, for the drawn looks and for any colour an agent brings', () => {
  for (const p of Object.values(ORB)) {
    assert.ok(contrast(p.text, '#111113') >= 4.5, `${p.name} on dark`);
    assert.ok(contrast(p.textLight, '#ffffff') >= 4.5, `${p.name} on light`);
  }
  for (const c of ['#0000ef', '#000000', '#ffffff', '#ffd400', '#5655D0', '#7c8396', '#00ff88']) {
    const look = lookOf('letter:S', c);
    for (const k of ['hi', 'hue', 'lo', 'alt', 'text', 'textLight']) assert.match(look.paint[k], /^#[0-9a-f]{6}$/i, `${c} ${k} ${look.paint[k]}`);
    assert.ok(contrast(textOf('letter:S', c, true), '#111113') >= 4.5, `${c} on dark`);
    assert.ok(contrast(textOf('letter:S', c, false), '#ffffff') >= 4.5, `${c} on light`);
  }
  assert.equal(lookOf('claude', '#0000ef'), LOOK.claude, 'a known mark keeps its drawn look whatever the config says');
  assert.equal(textOf('letter:S', 'var(--x)', true), 'var(--x)');
  assert.equal(textOfHue(hueOf('claude'), true), ORB.claude.text);
  assert.equal(hueOf('letter:S'), undefined);
  assert.notEqual(lookOf('letter:S', '#22aa66').id, lookOf('letter:S', '#aa2266').id);
});

test('B76: an agent that speaks while it edits a file shows both; a step that only reads does not', () => {
  const now = Date.parse('2026-12-11T10:00:10Z');
  const run = (tool, more = {}) => crewStates({
    members: [{ id: 'a' }], tasks: [], now, speakingId: 'a', ...more,
    events: [
      { seq: 1, ts: '2026-12-11T10:00:05Z', tag: 'JOB+', src: 'system', text: 'j1', data: { job: 'j1', agent: 'a' } },
      { seq: 2, ts: '2026-12-11T10:00:08Z', tag: 'MCP', src: 'tool', text: `${tool} plan.md`, data: { job: 'j1', tool } },
    ],
  }).get('a');
  assert.deepEqual([run('Write').state, run('Write').also], ['speaking', 'writing']);
  assert.equal(run('Read').also, undefined);
  assert.equal(run('Read', { statuses: { a: { state: 'writing', at: '2026-12-11T10:00:00Z' } } }).also, 'writing', 'its own status counts too');
  assert.equal(run('Write', { speakingId: null }).also, undefined, 'writing alone is one verb');
});

test('B72: a chat line in the transcript is its words: no marks, the links and bold kept', () => {
  assert.equal(plainText('Most show **two or three plans**.\n- [the brief](/artifacts/b.md)\n## Next\n`npm test`'), 'Most show two or three plans.\n• the brief\nNext\nnpm test');
  assert.deepEqual(pieces('See **[the brief](/artifacts/b.md)** now'), [{ text: 'See ' }, { text: 'the brief', href: '/artifacts/b.md', bold: true }, { text: ' now' }]);
  assert.equal(plainText('2 * 3 * 4 and a*b*c, https://x.y/a_b'), '2 * 3 * 4 and a*b*c, https://x.y/a_b', 'arithmetic and addresses are left alone');
  assert.equal(plainText('an *important* word'), 'an important word');
});

test('B121: every state the orb shows has its own animated mark beside its words, in the colour Speaking has; only Speaking and Needs you colour their words', async () => {
  const { STATUS, DOING_OF, HOST_DOING, statusLabel } = await import('../app/src/lib/status-label.ts');
  const all = ['rest', 'listening', 'thinking', 'reading', 'writing', 'speaking', 'needs', 'done', 'away'];
  assert.deepEqual(Object.keys(STATUS).sort(), [...all].sort(), 'one line for every verb the orb has');
  // one mark per state, never two states with the same one; only rest has none
  const marks = all.map((d) => STATUS[d].icon);
  assert.deepEqual(all.filter((d) => !STATUS[d].icon), ['rest']);
  assert.equal(new Set(marks.filter(Boolean)).size, all.length - 1);
  assert.deepEqual(Object.fromEntries(all.map((d) => [d, STATUS[d].icon])), { rest: null, listening: 'waves', thinking: 'dots', reading: 'lines', writing: 'pen', speaking: 'bars', needs: 'beacon', done: 'check', away: 'seat' });
  // the marks of the live verbs are in the participant's colour, like Speaking's bars; amber asks for you; away and rest are grey
  for (const d of ['listening', 'thinking', 'reading', 'writing', 'speaking', 'done']) assert.equal(STATUS[d].mark, 'self', d);
  assert.equal(STATUS.needs.mark, 'amber');
  assert.equal(STATUS.away.mark, 'dim');
  // only Speaking and Needs you colour their words (Nic, 12 Dec: five orbs listening must not all light up at once)
  assert.deepEqual(all.filter((d) => STATUS[d].words !== 'dim'), ['speaking', 'needs']);
  assert.equal(STATUS.speaking.words, 'self');
  assert.equal(STATUS.needs.words, 'amber');
  // the words: the state's own, or its note; a speaker always says Speaking
  assert.equal(statusLabel('thinking').text, 'Thinking');
  assert.deepEqual(statusLabel('writing', 'Writing pricing.md'), { icon: 'pen', mark: 'self', words: 'dim', text: 'Writing pricing.md' }, 'a working note: the mark in colour, the words grey');
  assert.equal(statusLabel('speaking', 'Reading decisions.md').text, 'Speaking');
  assert.equal(statusLabel('rest', '').icon, null);
  assert.equal(statusLabel('done').text, 'Delivered');
  // every crew state (lib/crew.ts) lands on a verb with a line, and so does each of Conn's
  const { STATE_TEXT } = await import('../app/src/lib/crew.ts');
  for (const st of Object.keys(STATE_TEXT)) assert.ok(STATUS[DOING_OF[st]], st);
  // Conn: paused, on hold, muted, quiet and ended show their words alone; the still ring is for Away and Offline only
  assert.deepEqual(HOST_DOING, { idle: 'rest', listening: 'listening', thinking: 'thinking', speaking: 'speaking', asleep: 'rest' });
  assert.equal(STATUS[HOST_DOING.asleep].icon, null);
  assert.equal(STATUS[DOING_OF.offline].icon, 'seat');
});

// B159 (15 Dec 16:23:41, "clean up your states, I can see Alpha and Claude thinking"): Claude said it was idle at 16:23:45
// while four tasks it had answered were still accepted, and its orb kept "••• <task> · 18:30"
test('B159: an agent that says it is idle after its open task last moved shows idle, with no task line and no clock', () => {
  const now = Date.parse('2026-12-15T16:24:00Z');
  const task = { id: 't28', from: 'human', to: 'a', ask: 'gentle scrolling in the presentation rules', status: 'accepted', created: '2026-12-15T16:05:15Z', updated: '2026-12-15T16:05:15Z' };
  const run = (st, tasks = [task]) => crewStates({ members: [{ id: 'a' }], tasks, now, events: [], statuses: { a: st } }).get('a');
  const idle = run({ state: 'idle', at: '2026-12-15T16:23:45Z' });
  assert.deepEqual([idle.state, idle.task, idle.note], ['idle', null, undefined]);
  // no open task and idle: nothing under the orb
  const none = run({ state: 'idle', at: '2026-12-15T16:23:45Z' }, []);
  assert.deepEqual([none.state, none.task], ['idle', null]);
  // a task that came after its idle is new work: thinking, with its line and clock
  const later = run({ state: 'idle', at: '2026-12-15T16:00:00Z' });
  assert.equal(later.state, 'thinking'); assert.equal(later.task?.id, 't28');
  // review: every open task against the idle: t1 taken up again after it shows, though t2 is newer
  const t2 = { ...task, id: 't29', created: '2026-12-15T16:06:00Z', updated: '2026-12-15T16:06:00Z' };
  const again = run({ state: 'idle', at: '2026-12-15T16:23:45Z' }, [{ ...task, updated: '2026-12-15T16:23:50Z' }, t2]);
  assert.deepEqual([again.state, again.task?.id], ['thinking', 't28']);
  // an idle the room set for it (a closed task, a lapse, a holding line taken back) is not its word
  assert.equal(run({ state: 'idle', at: '2026-12-15T16:23:45Z', via: 'room' }).state, 'thinking');
});
