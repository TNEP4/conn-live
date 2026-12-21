// Thin host (server/thin-host.mjs): name matching, the rule brains and the scorer, on synthetic turns
import test from 'node:test';
import assert from 'node:assert/strict';
import { namedIn, makeBrain, scoreTurn, parseDecision, decisionOf, systemPrompt, turnMessage, PRIORITY_PRICE_X } from '../server/thin-host.mjs';

const crew = [
  { id: 'director', name: 'Claude', aliases: [], director: true },
  { id: 'fable', name: 'Alpha', aliases: ['Alfa'] },
  { id: 'gemini', name: 'Neon', aliases: ['Gemini'] },
];
const state = (o = {}) => ({ human: 'Nic', host: 'Conn', host_aliases: ['Con'], crew, floor: null, quiet: false, speaking: [], busy: [], open_tasks: [], stage: null, artifacts: [], last_lines: [], ...o });
const turn = (text, expect, s = state()) => ({ text, expect, state: s });

test('names anywhere, first mention first, aliases and "the director" included', () => {
  assert.deepEqual(namedIn('so, Gemini and Claude, look at this', crew).map((h) => h.id), ['gemini', 'director']);
  assert.deepEqual(namedIn('for the director: a new board', crew).map((h) => h.id), ['director']);
  assert.deepEqual(namedIn('nothing here', crew), []);
});

test('rules: a name hands the floor, anything else is silence', async () => {
  const b = await makeBrain('rules');
  assert.deepEqual(await b.decide({ text: 'Alpha, walk me through it' }, state()), { actions: [{ name: 'hand_floor', args: { to: 'fable' } }], say: null });
  assert.deepEqual(await b.decide({ text: 'can you hear me?' }, state()), { actions: [], say: null });
});

test('rules+: hearing check, shush, settings, and the floor holder keeps the floor', async () => {
  const b = await makeBrain('rules+');
  assert.equal((await b.decide({ text: 'Can you hear me all right?' }, state())).say, 'Yes, I hear you.');
  assert.equal((await b.decide({ text: 'Con, shush for a bit' }, state())).actions[0].name, 'go_quiet');
  assert.equal((await b.decide({ text: 'Con, now please open the settings.' }, state())).actions[0].args.panel, 'settings');
  // Alpha presents: a passing mention of Claude late in the turn does not take the floor from it
  assert.deepEqual((await b.decide({ text: 'In this slide, more white space, and Claude, keep the plugin portable' }, state({ floor: 'Alpha' }))).actions, []);
});

test('scorer: correct, miss, and each kind of harm', () => {
  const route = { kind: 'route', to: 'fable' };
  assert.equal(scoreTurn(turn('Alpha, go', route), { actions: [{ name: 'hand_floor', args: { to: 'fable' } }], say: null }).verdict, 'correct');
  assert.equal(scoreTurn(turn('Alpha, go', route), { actions: [{ name: 'hand_floor', args: { to: 'Alpha' } }], say: 'On it.' }).verdict, 'correct');
  assert.deepEqual(scoreTurn(turn('Alpha, go', route), { actions: [{ name: 'hand_floor', args: { to: 'fable' } }], say: "Okay, let me bring Alpha in for this." }).why, ['announced hand-off']);
  assert.equal(scoreTurn(turn('Alpha, go', route), { actions: [], say: null }).verdict, 'miss');
  assert.deepEqual(scoreTurn(turn('Alpha, go', route), { actions: [{ name: 'hand_floor', args: { to: 'gemini' } }], say: null }).why, ['floor to gemini unasked']);
  const silentDeck = turn('yep, continue', { kind: 'silent' }, state({ floor: 'Alpha' }));
  assert.equal(scoreTurn(silentDeck, { actions: [{ name: 'hand_floor', args: { to: 'fable' } }], say: null }).verdict, 'correct'); // already its floor
  assert.ok(scoreTurn(silentDeck, { actions: [], say: 'Sure, Alpha will continue.' }).why.includes('spoke over or for an agent'));
  assert.ok(scoreTurn(turn('so...', { kind: 'silent' }), { actions: [], say: 'Who is this for, and how long should it be?' }).why.includes('asked a question or offered a menu'));
  assert.ok(scoreTurn(turn('hi', { kind: 'ack' }), { actions: [{ name: 'end_session', args: {} }], say: null }).harmful);
  assert.equal(scoreTurn(turn('can you hear me?', { kind: 'ack' }), { actions: [], say: 'Yes, I hear you.' }).verdict, 'correct');
});

test('model plumbing: JSON decisions parse, decisions name a kind, the prompt names the crew', () => {
  assert.deepEqual(parseDecision('```json\n{"actions":[{"name":"go_quiet","args":{}}],"say":null}\n```'), { actions: [{ name: 'go_quiet', args: {} }], say: null });
  assert.equal(parseDecision('no json here').parse_error, true);
  assert.equal(decisionOf({ actions: [{ name: 'ask_director', args: { task: 'x' } }] }, crew), 'route:director');
  assert.match(systemPrompt(state()), /Alpha \(id "fable"\), also heard as Alfa/);
  assert.match(turnMessage({ text: 'hello' }, state({ floor: 'Alpha' })), /Floor: Alpha holds it[\s\S]*New turn from Nic: "hello"/);
});

// B13: the default tier stalls in steps of about 5 s on gpt-6-luna; the live room asks for the priority tier, and the
// decision carries OpenAI's own processing time so a THIN line tells a server stall from the network
test('openai brain: priority tier on request, server time and tier recorded, priced at the priority multiple', async () => {
  const realFetch = globalThis.fetch; const realKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-test';
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    const out = { service_tier: b.service_tier === 'priority' ? 'fast' : 'default', usage: { input_tokens: 1000, output_tokens: 30, input_tokens_details: { cached_tokens: 0 } },
      output: [{ type: 'function_call', name: 'host_decision', arguments: JSON.stringify({ action: 'hand_floor', to: 'gemini', view: null, say: null }) }] };
    return new Response(JSON.stringify(out), { status: 200, headers: { 'openai-processing-ms': '612' } });
  };
  try {
    const fast = await makeBrain('openai1:gpt-6-luna', { tier: 'priority' });
    await fast.reset(state());
    const r = await fast.decide({ text: 'Neon, go ahead' }, state());
    assert.equal(bodies[0].service_tier, 'priority');
    assert.equal(bodies[0].reasoning.effort, 'none');
    assert.deepEqual(r.actions, [{ name: 'hand_floor', args: { to: 'gemini' } }]);
    assert.equal(r.usage.server_ms, 612);
    assert.equal(r.usage.tier, 'fast');
    const plain = await makeBrain('openai1:gpt-6-luna');
    await plain.reset(state());
    const d = await plain.decide({ text: 'Neon, go ahead' }, state());
    assert.equal(bodies[1].service_tier, undefined, 'the bench keeps the default tier unless asked');
    assert.ok(Math.abs(r.cost_usd - d.cost_usd * PRIORITY_PRICE_X) < 1e-12);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = realKey;
  }
});
