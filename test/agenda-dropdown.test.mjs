// The agenda dropdown (design agenda-redesign, approved by Nic 15 Dec; app/src/lib/agenda-rows.ts and
// app/src/components/agenda.tsx). Pure, no browser: a row's state, its one action, its "..." menu against the approved
// mock, the marks the moves wear, the line under the title, and the layout rules that keep every row one height
// (read from the source, where a rule is a class).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACTION, MENU, MOVES_TO, draftProblem, editBase, editConflict, menuFor, menuLabel, outcomeDraft, outcomeEditArgs, rowState, secondLine } from '../app/src/lib/agenda-rows.ts';
import { createMeeting } from '../server/meeting.mjs';
import { createAgenda } from '../server/agenda.mjs';
import { createFileStore } from '../server/store.mjs';
import { ACTIONS } from '../server/actions.mjs';

const read = (p) => fs.readFileSync(new URL(`../app/${p}`, import.meta.url), 'utf8');
const STATES = ['now', 'next', 'parked', 'done', 'confirm'];

test('agenda rows: a closed or parked item with an outcome nobody confirmed is waiting on a Confirm', () => {
  assert.equal(rowState({ status: 'done', outcome: 'Three plans' }, { confirmed: false }), 'confirm');
  assert.equal(rowState({ status: 'parked', outcome: 'Wait for the hotel' }, { confirmed: false }), 'confirm');
  assert.equal(rowState({ status: 'done', outcome: 'Three plans' }, { confirmed: true }), 'done');
  assert.equal(rowState({ status: 'done', outcome: 'Three plans' }), 'done', 'no record: nothing to confirm');
  assert.equal(rowState({ status: 'parked' }, { confirmed: false }), 'parked', 'parked with no outcome line: nothing to confirm');
  assert.equal(rowState({ status: 'now', outcome: 'old' }, { confirmed: false }), 'now', 'a reopened item is open again');
  assert.equal(rowState({ status: 'next' }), 'next');
});

test('agenda rows: one action on the right, by state, as the mock has it', () => {
  assert.deepEqual(ACTION.now, { cmd: 'close', label: 'Close', tone: 'primary' });
  assert.deepEqual(ACTION.confirm, { cmd: 'confirm', label: 'Confirm', tone: 'amber' });
  assert.deepEqual(ACTION.next, { cmd: 'now', label: 'Start', tone: 'quiet' });
  assert.deepEqual(ACTION.parked, { cmd: 'now', label: 'Resume', tone: 'quiet' });
  assert.equal(ACTION.done, null);
  // the mock's own table says the same
  const mock = read('design/scenes/agenda-redesign/_mock.tsx');
  for (const s of STATES) {
    const m = mock.match(new RegExp(`\\n  ${s}: (null|\\{ label: "([^"]+)", tone: "(\\w+)" \\})`));
    assert.ok(m, `the mock has an action for ${s}`);
    if (m[1] === 'null') assert.equal(ACTION[s], null, s);
    else assert.deepEqual([ACTION[s].label, ACTION[s].tone], [m[2], m[3]], s);
  }
});

test('agenda rows: the "..." menu lists what the mock lists for each state', () => {
  const mock = read('design/scenes/agenda-redesign/_mock.tsx');
  for (const s of STATES) {
    const m = mock.match(new RegExp(`\\n  ${s}: \\[([^\\]]+)\\],`));
    assert.ok(m, `the mock has a menu for ${s}`);
    const want = JSON.parse(`[${m[1]}]`);
    const got = MENU[s].map((c) => (c === '-' ? '-' : menuLabel(c, s)));
    assert.deepEqual(got, want, s);
  }
  for (const s of STATES) assert.deepEqual([...menuFor(s, true)], ['details'], `an observer only opens the details (${s})`);
});

test('agenda rows: a move wears the mark of the state it leads to', () => {
  assert.equal(MOVES_TO.now, 'now', 'Make now: the now mark');
  assert.equal(MOVES_TO.parked, 'parked', 'Park: the pause mark');
  assert.equal(MOVES_TO.close, 'done', 'Close with an outcome: the green check');
  assert.equal(MOVES_TO.next, 'next', 'Back to next and Reopen: the empty ring');
  for (const c of ['details', 'rename', 'outcome', 'remove']) assert.equal(MOVES_TO[c], undefined, `${c} has a Phosphor icon, not a mark`);
  assert.equal(menuLabel('next', 'done'), 'Reopen');
  assert.equal(menuLabel('next', 'confirm'), 'Reopen');
  assert.equal(menuLabel('next', 'now'), 'Back to next');
  const src = read('src/components/agenda.tsx');
  assert.match(src, /c === "remove" && "text-destructive"/, 'Remove is red, as in the mock');
  for (const icon of ['TextAlignLeftIcon', 'CursorTextIcon', 'PencilSimpleIcon', 'TrashIcon']) assert.match(src, new RegExp(icon), `${icon} is in the menu`);
});

test('agenda rows: the line under the title is the outcome once there is one to show, else the detail', () => {
  assert.equal(secondLine({ status: 'done', outcome: 'Three plans', detail: 'How many plans' }, 'done'), 'Three plans');
  assert.equal(secondLine({ status: 'parked', outcome: 'Later', detail: 'Refunds' }, 'confirm'), 'Later');
  assert.equal(secondLine({ status: 'parked', outcome: 'Later', detail: 'Refunds' }, 'parked'), 'Refunds');
  assert.equal(secondLine({ status: 'next', detail: 'Monthly and annual' }, 'next'), 'Monthly and annual');
  assert.equal(secondLine({ status: 'next' }, 'next'), '');
});

test('agenda dropdown: rows are one height and never grow; details and edits stay inside the row or the dropdown', () => {
  const src = read('src/components/agenda.tsx');
  assert.match(src, /big \? "h-\[68px\]" : "h-\[52px\]"/, 'one fixed row height (52 px, 68 on the phone)');
  assert.doesNotMatch(src, /"more"|"less"|data-agenda-more/, 'no row opens in place any more');
  assert.doesNotMatch(src, /whitespace-normal/, 'no row wraps its text');
  assert.match(src, /All topics/, 'the details page has a way back');
  assert.match(src, /reason === "escape-key" && back\.current\?\.\(\)/, 'Esc backs out of an edit or the details before it closes the dropdown');
});

test('agenda dropdown: its words carry no em dash', () => {
  const words = [...STATES.flatMap((s) => MENU[s].filter((c) => c !== '-').map((c) => menuLabel(c, s))), ...STATES.map((s) => ACTION[s]?.label ?? '')];
  const src = read('src/components/agenda.tsx');
  for (const w of words) assert.doesNotMatch(w, /\u2014/, w);
  assert.doesNotMatch(src, /\u2014/, 'agenda.tsx');
  assert.doesNotMatch(read('src/lib/agenda-rows.ts'), /\u2014/, 'agenda-rows.ts');
});

// ---------- P1: editing an outcome keeps its structure ----------
// the meeting on a stub room (as in test/meeting.test.mjs): agenda.close goes through the real close()
function meetingRoom() {
  let agenda = [{ id: 1, text: 'Plans: how many plans, and what separates them', status: 'now', outcome: '' }, { id: 2, text: 'Price points', status: 'next', outcome: '' }];
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }], meeting: {}, title: 'Pricing' },
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' }, humanId: 'human', directorId: 'director',
    state: { started: new Date().toISOString(), status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, nameOf: (id) => id,
    bus: { emit() {}, push() {} }, inject() {}, sysItem: (x) => ({ content: [{ text: x }] }), memory: { refresh() {} },
    artifacts: { list: () => [], write: async (name, md) => { ctx.written = md; return { name, version: 1 }; }, find: () => ({ version: 1 }) },
  };
  ctx.agenda = {
    list: () => agenda.map((x) => ({ ...x })),
    find: (ref) => agenda.find((x) => x.id === Number(ref)),
    setItem: async ({ item, status, outcome }) => { agenda = agenda.map((x) => (x.id === Number(item) ? { ...x, ...(status ? { status } : {}), ...(outcome !== undefined ? { outcome } : {}) } : x)); return { agenda: 'text', next: null }; },
  };
  ctx.meeting = createMeeting(ctx);
  return ctx;
}
const wire = (ctx, id) => ({ ...ctx.meeting.snapshot().outcomes[id] });

test('P1: Edit the outcome keeps the decision\'s next steps, owners, dates and open question; never flattens them', async () => {
  const ctx = meetingRoom();
  await ctx.meeting.close({ item: 1, decision: 'Three plans: Free, Pro and Team', next_steps: [{ step: 'Write the plan descriptions', owner: 'Alpha', due: 'Friday' }], open_question: 'Annual discount?' }, 'voice', { kind: 'voice' });
  const record = wire(ctx, '1');
  const item = { ...ctx.agenda.find(1), title: 'Plans' };
  // the field holds the decision alone, not the formatted line
  assert.equal(outcomeDraft(record, item), 'Three plans: Free, Pro and Team');
  // saved unchanged: nothing is sent, nothing re-closed
  assert.equal(outcomeEditArgs('1', record, item, ' Three plans:  Free, Pro and Team '), null);
  // a changed decision: the structure rides along and survives the close
  const args = outcomeEditArgs('1', record, item, 'Two plans: Free and Pro');
  assert.deepEqual(args, { item: 1, decision: 'Two plans: Free and Pro', next_steps: [{ step: 'Write the plan descriptions', owner: 'Alpha', due: 'Friday' }], open_question: 'Annual discount?' });
  await ctx.meeting.close(args, 'human', { kind: 'human' });
  const after = wire(ctx, '1');
  assert.equal(after.decision, 'Two plans: Free and Pro');
  assert.deepEqual(after.next_steps, [{ step: 'Write the plan descriptions', owner: 'Alpha', due: 'Friday' }]);
  assert.equal(after.open_question, 'Annual discount?');
  assert.equal(after.outcome, undefined, 'never flattened into a one-line outcome');
  assert.equal(after.confirmed, true, 'the human\'s own edit is confirmed');
  await ctx.meeting.deliverable({ reason: 'asked', by: 'human' });
  assert.match(ctx.written, /Write the plan descriptions/);
  assert.doesNotMatch(ctx.written, /None recorded/);
  // a one-line outcome edits as one, and a parked item stays parked
  assert.deepEqual(outcomeEditArgs('2', { outcome: 'Later' }, { status: 'parked', outcome: 'Later' }, 'After the call'), { item: 2, outcome: 'After the call', park: true });
  // only next steps: the field is the decision (outcome would not show beside steps), the steps stay
  assert.deepEqual(outcomeEditArgs('2', { next_steps: [{ step: 'Ask' }] }, { status: 'done', outcome: 'Next: Ask' }, 'Ask the hotel'), { item: 2, decision: 'Ask the hotel', next_steps: [{ step: 'Ask' }] });
});

test('agenda edits: limits are caught before sending, with words that say how to fix them', () => {
  assert.equal(draftProblem('rename', 'Build split'), null);
  assert.match(draftProblem('rename', '   '), /Give the topic a name/);
  assert.match(draftProblem('rename', 'x'.repeat(97)), /under 96 characters \(it has 97\)/);
  assert.equal(draftProblem('close', ''), null, 'Close with nothing closes it with no outcome line');
  assert.match(draftProblem('close', 'y'.repeat(401)), /under 400 characters/);
  assert.match(draftProblem('outcome', ''), /Write the outcome/);
  assert.equal(draftProblem('outcome', '', { next_steps: [{ step: 'Ask' }] }), null, 'the steps still carry it');
});

test('agenda edits: a save against an item the room changed meanwhile is a conflict, not a silent overwrite', () => {
  const base = editBase({ title: 'Build split', status: 'next', outcome: '' }, 7);
  assert.equal(base.rev, 7);
  assert.equal(editConflict('rename', base, { title: 'Build split', status: 'now' }), false, 'a rename only cares about the title');
  assert.equal(editConflict('rename', base, { title: 'Who builds it', status: 'next' }), true);
  assert.equal(editConflict('close', base, { title: 'Build split', status: 'done', outcome: 'x' }), true, 'someone else closed it');
  const closed = editBase({ title: 'Plans', status: 'done', outcome: 'Three' }, 3);
  assert.equal(editConflict('outcome', closed, { title: 'Plans', status: 'next', outcome: 'Three' }), true, 'reopened meanwhile');
  assert.equal(editConflict('outcome', closed, { title: 'Plans', status: 'done', outcome: 'Two' }), true, 'a new outcome meanwhile');
  assert.equal(editConflict('outcome', closed, { title: 'Plans', status: 'done', outcome: 'Three' }), false);
  assert.equal(editConflict('rename', base, undefined), true, 'removed meanwhile');
  const src = read('src/components/agenda.tsx');
  assert.match(src, /data-no-hotkeys=""/, 'a typed menu letter never reaches the M-to-mute shortcut');
  assert.match(src, /\[@media\(hover:hover\)\]:opacity-0/, 'Start and Resume hide only where a pointer can hover');
  assert.match(src, /if \(e\.defaultPrevented\) return e\.stopPropagation\(\)/, 'an Esc a row menu took closes only that menu');
});

// ---------- agenda.remove_item ----------
function agendaRoom() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-agenda-remove-'));
  fs.writeFileSync(path.join(dir, 'agenda.md'), '1. [now] Plans\n2. [next] Price points\n3. [next] Build split\n');
  const events = []; const injects = []; const pushes = [];
  const ctx = {
    store: createFileStore(dir), state: {}, saveState() {}, names: { human: 'Nic', voice: 'Conn' }, nameOf: (id) => ({ human: 'Nic' }[id] || id),
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }] },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, p) => pushes.push({ type, ...p }) },
    inject: (item) => injects.push(item.content[0].text), sysItem: (x) => ({ content: [{ text: x }] }),
  };
  return { ctx, dir, events, injects, pushes };
}

test('agenda.remove_item: the human removes an item; the room hears it; its id is never reused', async () => {
  const action = ACTIONS.find((a) => a.name === 'agenda.remove_item');
  assert.ok(action, 'the action exists');
  assert.deepEqual(action.who, ['human'], 'the human only: an agent proposes it instead');
  assert.equal(action.voice, undefined, 'no voice tool');
  assert.deepEqual(Object.keys(action.schema.properties).sort(), ['expected_rev', 'item']);

  const r = agendaRoom();
  r.ctx.agenda = await createAgenda(r.ctx);
  const rev = r.ctx.agenda.rev();
  await assert.rejects(action.handler(r.ctx, { item: 3, expected_rev: rev + 5 }, { by: 'human' }), (e) => e.status === 409, 'a stale rev is refused');
  const out = await action.handler(r.ctx, { item: 3, expected_rev: rev }, { by: 'human' });
  assert.equal(out.rev, rev + 1);
  assert.deepEqual(r.ctx.agenda.list().map((x) => x.id), [1, 2]);
  assert.doesNotMatch(fs.readFileSync(path.join(r.dir, 'agenda.md'), 'utf8'), /Build split/);
  // the room hears it like any agenda change: the AGENDA event, the push to the tabs, the line every voice gets
  const ev = r.events.find((e) => e.tag === 'AGENDA');
  assert.match(ev.text, /^removed 3: Build split/);
  assert.equal(ev.data.removed, true);
  assert.equal(r.pushes.at(-1).type, 'agenda');
  assert.equal(r.pushes.at(-1).items.length, 2);
  assert.match(r.injects.at(-1), /Nic updated the agenda:\n1\. \[now\] Plans\n2\. \[next\] Price points$/);
  // a later item takes a new id, never the removed one (its time and outcome are keyed by it)
  const added = await r.ctx.agenda.addItem({ text: 'Refunds' }, 'human');
  assert.equal(added.item.id, 4);
  await assert.rejects(action.handler(r.ctx, { item: 3 }, { by: 'human' }), (e) => e.status === 404);
});
