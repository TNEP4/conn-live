// B101: the springs everything on screen moves by, where a pane opens from, and the foot of the call (B94). Pure, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CSS_MS, FEEL, advance, curve, seam, still } from '../app/src/lib/spring.ts';
import { FOOT, crewBlockH } from '../app/src/lib/crew.ts';
import { ORB, lookOf } from '../app/src/lib/orb-look.ts';
import { contrast } from '../app/src/lib/contrast.ts';
import { speakerGlass, tabPose, tabStateOf } from '../app/src/lib/conn-mark.ts';
import { keepLeaving } from '../app/src/lib/leaving.ts';

const run = (g, feel, dt, s) => { const path = [g]; for (let t = 0; t < s - 1e-9; t += dt) path.push((g = advance(g, feel, dt))); return path; };

test('B101: every spring closes its gap, quickly, and a pane never goes past its place', () => {
  for (const [name, feel] of Object.entries(FEEL)) {
    const path = run({ x: 1000, v: 0 }, feel, 1 / 60, 0.8);
    assert.ok(still(path.at(-1), 1.5), `${name} is there after 0.8 s: ${path.at(-1).x}`);
    assert.ok(Math.abs(path[21].x) < 90, `${name}: over 90% of the way in 350 ms, ${path[21].x} left`);
    assert.ok(Math.min(...path.map((g) => g.x)) > (feel[1] >= 1 ? -1e-6 : -1), `${name} does not swing back`);
  }
});

test('B101: the path is the same at any frame rate, so a slow frame never bends it', () => {
  for (const feel of Object.values(FEEL)) {
    const a = run({ x: 480, v: -900 }, feel, 1 / 120, 0.2).at(-1), b = run({ x: 480, v: -900 }, feel, 1 / 20, 0.2).at(-1);
    assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.v - b.v) < 1e-6);
  }
});

test('B101: turned round on its way, a thing goes on from where it is at the speed it has', () => {
  const dt = 1 / 60;
  for (const feel of Object.values(FEEL)) {
    // a layout changes its mind three times: each time the new gap is added to what is left, the speed is kept
    let g = { x: 900, v: 0 }, place = 0;
    const seen = [];
    for (let i = 0; i < 90; i++) {
      for (const [at, to] of [[6, 900], [11, -300], [15, 0]]) if (i === at) { g = { x: g.x + place - to, v: g.v }; place = to; }
      seen.push(place + g.x);
      g = advance(g, feel, dt);
    }
    const steps = seen.slice(1).map((x, i) => x - seen[i]);
    const worst = Math.max(...steps.slice(1).map((s, i) => Math.abs(s - steps[i])));
    assert.ok(worst < 0.09 * 1200, `no jump between two frames: the step changed by ${worst.toFixed(1)}`);
    assert.ok(Math.abs(seen.at(-1)) < 1);
  }
});

test('B101: CSS moves by the same numbers', () => {
  const css = fs.readFileSync(new URL('../app/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`--move-quick: ${CSS_MS.quick}ms;`));
  assert.match(css, new RegExp(`--move-calm: ${CSS_MS.calm}ms;`));
  assert.ok(css.includes(`--move-ease: linear(${curve().join(', ')});`), `styles.css holds another curve than ${curve().join(', ')}`);
});

test('B101: a pane opens from the edge it shares with its neighbour on the right, else from the end of the row', () => {
  const pane = (order, l, r) => ({ order, span: { l, r } });
  assert.equal(seam(1, [], 1428), 1428, 'Talk to Work: the stage comes in from the right');
  assert.equal(seam(1, [pane(2, 988, 1428)], 1428), 988, 'the chat is open: the stage opens beside it');
  assert.equal(seam(1, [pane(2, 12, 1428)], 1428), 12, 'Review to Focus: the stage pushes the chat out to the right');
  assert.equal(seam(2, [pane(1, 12, 1428)], 1428), 1428, 'the panel is always the last one');
});

test('B94: the command bar sits 14 px above the edge, the captions clear it, the orbs clear the captions', () => {
  const BAR_H = 58;
  assert.equal(FOOT.bar, 14);
  for (const size of ['lg', 'sm']) {
    const gap = FOOT.captions[size] - FOOT.bar - BAR_H;
    assert.ok(gap >= 12 && gap <= 20, `${size}: ${gap} px between the bar and the captions`);
    const lines = size === 'lg' ? 3 * 1.375 * 24 + 24 + 8 : 3 * 1.375 * 15 + 18 + 6; // three lines and the one before
    assert.ok(FOOT.room[size] >= FOOT.captions[size] + lines, `${size}: room for three lines`);
  }
  assert.ok(FOOT.toast >= FOOT.bar + BAR_H && FOOT.room.none >= FOOT.bar + BAR_H);
  // an orb with its name, as tall as it is drawn (measured in the browser): what layoutCrew centres on its place
  assert.deepEqual([84, 124].map((s) => Math.round(crewBlockH(s))), [115, 150]);
});

test('B103: the tab icon says what the room does: your voice first, whose voice in its colour, an amber dot beside any of it', () => {
  const s = (o) => tabStateOf({ conn: 'live', ...o });
  assert.deepEqual(s({}), { doing: 'rest', needs: false });
  assert.deepEqual(s({ humanTalking: true, voice: ORB.claude.hue }), { doing: 'hearing', needs: false }, 'you cut in: it hears you');
  assert.deepEqual(s({ humanTalking: true, muted: true, thinking: true }), { doing: 'thinking', needs: false }, 'muted: it cannot hear you');
  assert.deepEqual(s({ voice: ORB.claude.hue, thinking: true, waiting: true }), { doing: 'speaking', voice: ORB.claude.hue, needs: true });
  assert.equal(s({ held: true, voice: ORB.claude.hue }).doing, 'away');
  assert.equal(tabStateOf({ conn: 'ready' }).doing, 'rest');
  assert.equal(tabStateOf({ conn: 'paused' }).doing, 'away');
  assert.deepEqual(tabStateOf({ conn: 'ended', waiting: true }), { doing: 'away', needs: false }, 'over: nobody waits any more');
  // every state is its own picture, also in grey: a ring or none, a quarter ring or a whole one, a dot or none
  const shape = (p) => `${p.ring} ${p.arc} ${p.dot} ${p.hue0},${p.hue1},${p.hue2} ${p.grey}`;
  const all = [s({}), s({ humanTalking: true }), s({ voice: ORB.conn.hue }), s({ thinking: true }), s({ waiting: true }), s({ held: true })].map(tabPose);
  assert.equal(new Set(all.map(shape)).size, all.length);
  // a ring reads on a dark and on a light tab bar
  for (const who of ['conn', 'claude', 'gemini']) {
    const p = tabPose(s({ voice: ORB[who].hue })), hex = `#${[p.r, p.g, p.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    for (const bar of ['#1f2023', '#ffffff']) assert.ok(contrast(hex, bar) >= 2.4, `${who} ${hex} on ${bar}: ${contrast(hex, bar).toFixed(2)}`);
  }
});

test('B121: when an agent speaks the whole tab orb takes its glass, ring and inside; Conn stays blue, you stay green', () => {
  const hex = (...v) => `#${v.map((x) => x.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  const glass = (p) => ({ hi: hex(p.hi0, p.hi1, p.hi2), hue: hex(p.hue0, p.hue1, p.hue2), lo: hex(p.lo0, p.lo1, p.lo2), alt: hex(p.alt0, p.alt1, p.alt2) });
  const ring = (p) => hex(p.r, p.g, p.b);
  const s = (o) => tabStateOf({ conn: 'live', ...o });
  const rest = tabPose(s({}));
  // Conn speaking: its blue ball, unchanged, in its blue ring
  const conn = tabPose(s({ voice: ORB.conn.hue }));
  assert.deepEqual(glass(conn), glass(rest), 'Conn speaking keeps the ball it has at rest');
  assert.equal(ring(conn), '#8095F4');
  // the human talking: green inside, green ring, whoever else was speaking
  const you = tabPose(s({ humanTalking: true, voice: ORB.claude.hue }));
  assert.equal(glass(you).hue, ORB.human.hue.toUpperCase());
  assert.equal(ring(you), ORB.human.hue.toUpperCase());
  // an agent speaking: the ball is its own glass, the ring its body colour (as the big orb)
  for (const who of ['claude', 'gemini']) {
    const p = tabPose(s({ voice: ORB[who].hue })), g = glass(p), want = speakerGlass(ORB[who].hue);
    assert.equal(g.hi, ORB[who].hi.toUpperCase(), `${who}: the light of its glass`);
    assert.equal(g.lo, ORB[who].lo.toUpperCase(), `${who}: the shade of its glass`);
    assert.equal(g.hue, want.hue.toUpperCase(), `${who}: its body`);
    assert.equal(ring(p), want.hue.toUpperCase(), `${who}: the ring is the body's colour`);
    assert.notEqual(g.hue, glass(rest).hue, `${who}: not Conn's blue`);
  }
  // an agent with no drawn look: the glass the big orb makes from its colour (lookOf), never Conn's
  for (const c of ['#22AA88', '#FFE066', '#101010', '#C0007A']) {
    const p = tabPose(s({ voice: c })), made = lookOf('letter:?', c).paint;
    assert.equal(glass(p).hi, made.hi.toUpperCase(), `${c}: made from its colour`);
    assert.notEqual(glass(p).hue, glass(rest).hue);
    for (const bar of ['#1f2023', '#ffffff']) assert.ok(contrast(ring(p), bar) >= 2.4, `${c} ring ${ring(p)} on ${bar}: ${contrast(ring(p), bar).toFixed(2)}`);
  }
  // the room passes the speaker's own glass (its mark and colour, as the big orb): a custom agent wearing a known orb's
  // colour, even Conn's, keeps the glass it has on screen, never the known one's
  for (const c of [ORB.conn.hue, ORB.claude.hue]) {
    const own = lookOf('letter:S', c).paint, p = tabPose(s({ voice: c, glass: own }));
    assert.equal(glass(p).hi, own.hi.toUpperCase(), `${c}: its own light`);
    assert.equal(glass(p).lo, own.lo.toUpperCase(), `${c}: its own shade`);
    assert.notEqual(ring(p), '#8095F4', `${c}: not Conn's blue ring`);
  }
  assert.notEqual(tabStateOf({ conn: 'live', voice: ORB.conn.hue, glass: lookOf('letter:S', ORB.conn.hue).paint }).glass, undefined);
  const claudeOwn = tabPose(s({ voice: ORB.claude.hue, glass: ORB.claude }));
  assert.equal(glass(claudeOwn).hi, ORB.claude.hi.toUpperCase(), 'a known orb passes its drawn pair');
  // not a colour the tab can draw: Conn's blue, as before
  assert.deepEqual(glass(tabPose(s({ voice: 'var(--x)' }))), glass(rest));
  // it stops: back to Conn's blue (the painter glides there)
  assert.deepEqual(glass(tabPose(s({}))), glass(rest));
  // still grey when away, amber dot unchanged
  assert.equal(tabPose(s({ held: true })).grey, 1);
  assert.equal(tabPose(s({ voice: ORB.claude.hue, waiting: true })).dot, 1);
});

test('B101: what leaves a list stays a moment, in its place, and may come back', () => {
  const id = (x) => x, say = (k) => k.map((x) => (x.gone ? `(${x.item})` : x.item)).join(' ');
  const all = keepLeaving([], ['claude', 'alpha', 'neon'], id);
  const one = keepLeaving(all, ['claude', 'neon'], id);
  assert.equal(say(one), 'claude (alpha) neon', 'in the place it had, so its neighbours are not moved in the page');
  assert.equal(say(keepLeaving(one, ['neon'], id)), '(claude) (alpha) neon', 'a second one goes while the first still does');
  assert.equal(say(keepLeaving(one, ['claude', 'alpha', 'neon'], id)), 'claude alpha neon', 'back before it was gone: the same one');
  assert.equal(say(keepLeaving(one, ['claude', 'neon', 'scout'], id)), 'claude (alpha) neon scout');
  assert.equal(say(keepLeaving(all, [], id)), '(claude) (alpha) (neon)', 'the last ones leave too');
});
