// B123: the stage's floating pill (app/src/components/stage-dock.tsx, app/src/lib/dock.ts). Pure, no browser: where it
// sits while a walkthrough plays, the corner an embedded app can push it to, its words, its resting contrast, and the
// layout rules that keep it clickable and inside its pane (read from the source, where a rule is a class).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BARE_PILL_TOP, DOCK_GAP, STAGE_BAR, dockFloor, dockSide, flipDock, onDockSide, resetDockSides, versionText } from '../app/src/lib/dock.ts';
import { addressParts, barParts, pillsLifted, proposalAsk } from '../app/src/lib/stage-bar.ts';
import { contrast } from '../app/src/lib/contrast.ts';

const src = (p) => fs.readFileSync(new URL(`../app/src/${p}`, import.meta.url), 'utf8');

test('stage bar, review P1: every pane\'s own controls sit above the bar, its own page\'s pane included', () => {
  assert.equal(dockFloor(false), DOCK_GAP);
  // the case the review found: a canvas on the left of a 50:50 split, no tour, no proposal; its Close and corner button
  // end at the middle of the stage, right under the centred address
  assert.equal(pillsLifted({ tour: false, page: true, proposal: false }), true, 'the address alone lifts every pill');
  assert.equal(pillsLifted({ tour: true, page: false, proposal: false }), true);
  assert.equal(pillsLifted({ tour: false, page: false, proposal: true }), true);
  assert.equal(pillsLifted({ tour: false, page: false, proposal: false }), false, 'no bar, nothing to clear');
  // by the bar's measured height: one line (38), a finger's (50), two lines on a narrow stage (90)
  for (const h of [STAGE_BAR.height, 50, 90]) assert.ok(dockFloor(true, DOCK_GAP, h) >= STAGE_BAR.bottom + h + 8, `a ${h} px bar is cleared`);
  assert.equal(dockFloor(true, 140, 38), 140, 'a pill already higher (a board) stays where it is');
  assert.equal(STAGE_BAR.bottom, DOCK_GAP, 'the bar sits on the pills\' own line');
  assert.ok(BARE_PILL_TOP > STAGE_BAR.bottom, "on a bare board the bar sits above the board's name pill");
  const cards = src('components/artifacts.tsx');
  // B340 (S25): while a tour runs the bar docks in a band of its own below the panes, so nothing needs lifting then
  assert.match(cards, /const lifted = !docked && pillsLifted\(\{ tour: walking, page: !!barPage, proposal: proposing \}\)/);
  assert.match(cards, /dockFloor\(lifted, DOCK_GAP, barHeight \|\| STAGE_BAR\.height\)/, 'every pane, by the measured height');
  assert.match(cards, /onHeight=\{setBarHeight\}/);
  const phone = src('components/phone.tsx');
  assert.match(phone, /dockFloor\(pillsLifted\(\{ tour: false, page: isBarPage\(current\), proposal: proposing \}\), DOCK_GAP, barHeight/);
  const bar = src('components/stage-bar.tsx');
  assert.match(bar, /pointer-events-none absolute inset-x-0 z-20 flex justify-center/, "the bar's full-width row lets clicks through");
  assert.match(bar, /new ResizeObserver\(measure\)/, 'it measures itself');
});

test('stage bar, review P1: on a narrow stage the words shrink and the bar wraps; no button shrinks or leaves it', () => {
  const bar = src('components/stage-bar.tsx');
  const dock = src('components/stage-dock.tsx');
  const walk = src('components/walkthrough.tsx');
  assert.match(bar, /data-stage-bar=""\s+className="pointer-events-auto flex min-w-0 max-w-full flex-wrap/, 'the bar wraps rather than clip');
  const BTN = /export const BAR_BTN =\s*"([^"]+)"/.exec(dock)[1];
  assert.match(BTN, /\bshrink-0\b/); assert.match(BTN, /\bsize-6\b/); assert.match(BTN, /pointer-coarse:size-9/);
  assert.match(bar, /const ACTION = "h-6 shrink-0/, 'Apply never shrinks');
  assert.match(walk, /<span className="flex shrink-0 items-center">/, 'the tour buttons never shrink');
  assert.match(walk, /min-w-\[4ch\] shrink truncate tabular-nums/, 'where it is truncates');
  assert.match(walk, /shrink-\[4\] truncate text-foreground/, 'why it stopped gives way first');
  assert.match(bar, /min-w-0 max-w-\[220px\] truncate text-\[12px\]/, 'the ask truncates');
  assert.match(bar, /<ProposalChip key=\{proposal\.id\}[^]*?\{withMenu && menu &&/, 'the proposal and the ... wrap together');
  // the widest part that cannot break, under a finger, fits the narrowest stage the review measured (Work on a 768 px
  // tablet: 264 px, less the row's px-3 on each side)
  const room = 264 - 24;
  const coarse = 36, sep = 1 + 8, pad = 6 + 4 + 2, gap = 4;
  const tour = pad + 18 + 6 + 4 * 8 /* 4ch of "step 2 of 7" */ + sep + 4 * coarse;
  const chip = pad + 2 + 20 + 6 + 0 /* the ask, truncated */ + 6 + (14 * 2 + 40) /* Apply under a finger */ + 6 + coarse + sep + coarse + gap;
  assert.ok(tour <= room, `the tour line needs ${tour} px of ${room}`);
  assert.ok(chip <= room, `the proposal line needs ${chip} px of ${room}`);
});

test('stage bar (option B): one slot, filled by weight', () => {
  assert.equal(barParts({ tour: false, page: false, proposal: false }), null, 'nothing to show: no bar');
  assert.deepEqual(barParts({ tour: false, page: true, proposal: false }), ['address', 'more'], 'just a canvas: the small address only');
  assert.deepEqual(barParts({ tour: false, page: true, proposal: true }), ['address', 'proposal', 'more']);
  assert.deepEqual(barParts({ tour: true, page: true, proposal: false }), ['tour', 'more'], 'a tour owns the bar: the address goes behind the ...');
  assert.deepEqual(barParts({ tour: true, page: true, proposal: true }), ['tour', 'proposal', 'more']);
  assert.deepEqual(barParts({ tour: true, page: false, proposal: false }), ['tour'], 'a tour over a doc: no ...');
  assert.deepEqual(barParts({ tour: false, page: false, proposal: true }), ['proposal'], 'a proposal alone still lands in the bar');
});

test('stage bar: a proposal asks in a few words; its sentence stays whole for the tooltip', () => {
  assert.equal(proposalAsk('closing the split (hides checklist.html)'), 'Close the split?');
  assert.equal(proposalAsk('the focus layout (hides the chat)'), 'Switch to focus?');
  assert.equal(proposalAsk('a layout change (hides the stage)'), 'Change the layout?');
  assert.equal(proposalAsk('opened signup-flow.mmd'), 'Show signup-flow.mmd?');
  assert.equal(proposalAsk('checklist.html (hides the chat)'), 'Show checklist.html?');
  assert.equal(proposalAsk('zoom into Pricing'), 'Zoom into Pricing?');
  assert.equal(proposalAsk('make the text bigger'), 'Bigger text?');
  assert.equal(proposalAsk('point at ## Team'), 'Point at ## Team?');
  assert.equal(proposalAsk('put plans.ts beside brief.md'), 'Show plans.ts beside?');
  assert.equal(proposalAsk(''), 'Change the view?');
  const view = src('lib/view.ts');
  assert.match(view, /showProposal\(\{/, 'a proposal is no longer a toast');
  assert.match(view, /ask: proposalAsk\(p\.summary \|\| what\)/);
  const toast = src('components/toast.tsx');
  assert.match(toast, /p && !barred \? fromProposal\(p\)/, 'with no stage bar on screen it still shows, in the toast row');
});

test('stage bar: the address is the host and the page, the full address is on top of the ...', () => {
  assert.deepEqual(addressParts('http://localhost:4809/#/b/site-artsy?f=home-hero'), { host: 'localhost:4809', page: 'site-artsy', full: 'localhost:4809/#/b/site-artsy?f=home-hero' });
  assert.deepEqual(addressParts('https://www.example.com/pricing'), { host: 'example.com', page: 'pricing', full: 'www.example.com/pricing' });
  assert.deepEqual(addressParts('https://example.com/'), { host: 'example.com', page: '', full: 'example.com/' });
  assert.equal(addressParts('not a url').host, 'not a url');
  const bar = src('components/stage-bar.tsx');
  for (const item of ['Back', 'Reload', 'Copy the address', 'Open in the browser', 'Type another address']) assert.ok(bar.includes(`</span> ${item}`), `the ... has ${item}`);
  for (const f of ['components/stage-bar.tsx', 'components/walkthrough.tsx', 'lib/stage-bar.ts', 'lib/proposal.ts']) assert.doesNotMatch(src(f), /\u2014/, `${f}: no em dashes`);
  assert.match(bar, /border bg-background\/95 py-1/, 'the bar is as opaque as a pill: its muted words keep 4.5:1 over any page');
  // review P2: the bar's words are opaque ink (the muted text, or the full one), 4.5:1 or more (the contrast test)
  for (const f of ['components/stage-bar.tsx', 'components/walkthrough.tsx']) assert.doesNotMatch(src(f), /text-(muted-)?foreground\/\d/, `${f}: no see-through ink`);
});

test('B123: the chip and the tooltip say the version, who wrote it and when', () => {
  const ago = () => '2 min ago';
  assert.equal(versionText({ version: 3, at: 'x' }, 'Codex', ago), 'v3 by Codex, 2 min ago');
  assert.equal(versionText({ version: 1 }, null, ago), 'v1');
  assert.equal(versionText({}, 'Alpha', ago), 'new by Alpha');
  assert.equal(versionText({ version: 2, writing: true }, 'Claude', ago), 'Claude is writing it');
  assert.equal(versionText({ writing: true }, null, ago), 'An agent is writing it');
});

test('B123: an embedded app can push its pill to the bottom left, and it stays there', () => {
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  resetDockSides();
  let told = 0;
  const off = onDockSide(() => told++);
  assert.equal(dockSide('canvas.url', store), 'right');
  flipDock('canvas.url', store);
  assert.equal(dockSide('canvas.url', store), 'left');
  assert.equal(dockSide('other.url', store), 'right', 'one artifact at a time');
  assert.equal(told, 1, 'the pills hear it');
  resetDockSides();
  assert.equal(dockSide('canvas.url', store), 'left', 'kept on this Mac');
  flipDock('canvas.url', store);
  assert.equal(dockSide('canvas.url', store), 'right');
  off();
  resetDockSides();
  mem.set('conn-live:dock-left', '{not json');
  assert.equal(dockSide('canvas.url', store), 'right', 'a broken record is ignored');
  resetDockSides();
  assert.equal(dockSide('x', null), 'right', 'no storage: right');
  resetDockSides();
});

/** oklch(L C h) to #rrggbb (Björn Ottosson's OKLab matrices) */
function oklchHex(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const enc = (v) => { v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)); };
  return lin.map(enc);
}
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const over = (fg, bg, t) => fg.map((v, i) => Math.round(v * t + bg[i] * (1 - t)));

test('B123: the pill is quiet through its frame, not its words: they read at 4.5:1 or more in both themes', () => {
  const css = src('styles.css');
  const rule = /\.m-dock \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /color: var\(--muted-foreground\);/, 'the resting ink is the muted text, whole');
  assert.doesNotMatch(rule, /(^|;)\s*color: color-mix/, 'no see-through ink');
  const theme = (sel) => {
    const block = css.slice(css.indexOf(sel)).split('}')[0];
    const v = (name) => { const m = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(block); return oklchHex(+m[1], +m[2], +m[3]); };
    return { fg: v('muted-foreground'), bg: v('background') };
  };
  for (const [name, sel] of [['light', ':root {'], ['dark', '.dark, [data-theme="dark"] {']]) {
    const { fg, bg } = theme(sel);
    // the pill is bg-background/95 over whatever is under it: the worst case is the opposite of the theme
    for (const under of [[0, 0, 0], [255, 255, 255]]) for (const alpha of [0.95]) {
      // a pane's pill and the stage bar alike (bg-background/95)
      const pill = over(bg, under, alpha);
      const c = contrast(hex(fg), hex(pill));
      assert.ok(c >= 4.5, `${name}: ${hex(fg)} on ${hex(pill)} is ${c.toFixed(2)}:1`);
    }
  }
});

test('B123: the pill fits its pane and lets the page under its row be clicked', () => {
  const dock = src('components/stage-dock.tsx');
  assert.match(dock, /@container\/dock pointer-events-none absolute z-20 flex/, 'its row spans the pane and lets clicks through');
  assert.match(dock, /m-dock pointer-events-auto flex min-w-0 max-w-full flex-wrap/, 'the pill is never wider than its pane: it wraps');
  const media = src('components/renderers/media.tsx');
  assert.equal(media.match(/max-w-\[min\(260px,55cqw\)\] shrink grow basis-24/g)?.length, 2, 'an address shrinks before anything wraps');
  assert.equal(media.match(/<CornerButton id=\{a\.id\} side=\{side\} \/>/g)?.length, 3, 'a web tab, a local app, and what is left of a pill whose address is in the stage bar can move');
  const page = src('components/page.tsx');
  assert.match(page, /<StageDock>\s*\{\/\*[^]*?\*\/\}\s*\{zoom && \(/, "Whole page is the pill's first button while zoomed in");
  assert.doesNotMatch(page, /absolute bottom-4 left-1\/2 z-10 flex h-9/, 'and no longer floats where the pill is');
  const board = src('components/whiteboard.tsx');
  assert.match(board, /right=\{history \? HISTORY_W \+ 12 : 16\}/, "a board's pill keeps left of its History drawer");
});

test("B123: a doc's first child is its measured column, so a resize keeps the reader's line (lib/motion.ts)", () => {
  const doc = src('components/doc.tsx');
  assert.match(doc, /<div data-page=""[^>]*>\s*\{\/\*[^]*?\*\/\}\s*<div aria-hidden data-measure="" className=\{cn\(MEASURE, "h-0"\)\} \/>/);
  const motion = src('lib/motion.ts');
  assert.match(motion, /page\.firstElementChild \?\? page/, 'motion.ts reads the first child for the line');
});
