// S25 (21 Dec): the walkthrough and caption items from the S24 test room (2026-12-21-s24-test), before v0.1.
// B338: Codex walked the human through its page (meet-conn.html) over the whole page or whole sections ("Can you please
//   focus on the right section you're talking about?", 15:45:51; "you forgot to focus on the right section", 15:47:26),
//   and backed out between topics with silent steps; Claude's zoom on the one part was "a proper zoom". One recipe for
//   every agent (the skill, the job prompt, the tool descriptions), and walkthrough.start / insert warn in their result.
// B339: the gap between an agent's orb and name and its caption line was too big: about half of it.
// B340: the walkthrough strip floated over the page and stacked on the page's own pill: it docks in a band of its own
//   at the stage's bottom edge while a tour runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const app = (p) => src(`app/src/${p}`);
const { readPage } = await import('../server/page-parts.mjs');
const { tourFocusWarnings, longPage } = await import('../server/tour-focus.mjs');
const { ACTIONS } = await import('../server/actions.mjs');
const dock = await import('../app/src/lib/dock.ts');

// the shape of the page Codex made in the test room (meet-conn.html), cut down
const MEET = `<header data-accent="teal"><h1>Talk to your agents. Work together, live.</h1><p>Conn is a voice room.</p></header>
<section id="room"><h2>Inside the room</h2><figure><svg viewBox="0 0 640 220" aria-label="You speak with Conn"><text x="1" y="1">Conn</text></svg><figcaption>Our room today.</figcaption></figure></section>
<section id="work"><h2>From conversation to work</h2><ol class="steps"><li class="done"><h3>You ask out loud</h3><p>Could we ask Codex?</p></li><li class="done"><h3>Conn hands it to Codex</h3><p>The conversation carries on.</p></li></ol></section>
<section id="possibilities"><h2>What would you bring?</h2><p>A design review, a decision, a demo.</p></section>`;
const DECK = '<section id="1"><h2>One</h2></section><section id="2"><h2>Two</h2></section>';
const ctxOf = (pages) => ({ pages: { read: async (name) => { if (!pages[name]) throw new Error('no such artifact'); return { name, html: pages[name], ...readPage(pages[name]) }; } } });
const ctx = ctxOf({ 'meet-conn.html': MEET, 'deck.html': DECK, 'short.html': '<header><h1>One thing</h1></header><section id="only"><h2>Only</h2><p>x</p></section>' });

test('B338: a long page is two or more sections; a deck the room made is not', () => {
  assert.deepEqual(longPage(readPage(MEET)), ['room', 'work', 'possibilities']);
  assert.equal(longPage({ html: DECK, ...readPage(DECK) }), null);
  assert.equal(longPage(readPage('<section id="only"><h2>Only</h2></section>')), null);
});

test('B338: the test room\'s first tour (lines over the whole page) is warned, step by step', async () => {
  // w1 (15:45:11): step 1 showed the whole page, steps 2 to 4 only spoke, so they stayed on it
  const w1 = [{ show: 'meet-conn.html', say: 'Conn is a live voice room.' }, { say: 'Look at the request in the middle.' }, { say: 'What if we were reviewing a design?' }];
  const [one, ...rest] = await tourFocusWarnings(ctx, w1);
  assert.equal(rest.length, 0);
  assert.match(one, /^steps 1, 2, 3 talk over the whole of meet-conn\.html, a page taller than the stage/);
  assert.match(one, /"meet-conn\.html#room zoom"/, 'it shows how to name a part, zoomed');
  assert.match(one, /room, work, possibilities/, 'and the sections to pick from');
});

test('B338: the second tour\'s silent zoom-outs flash past; zoomed parts and a section with a line are fine', async () => {
  // w2 (15:51:35): a silent "#room/heading" step before each zoom
  const w2 = [{ show: 'meet-conn.html#title zoom', say: 'Talk to your agents.' }, { show: 'meet-conn.html#work/heading' }, { show: 'meet-conn.html#work zoom', say: 'Your request.' }, { show: 'meet-conn.html#possibilities/heading' }];
  const w = await tourFocusWarnings(ctx, w2);
  assert.equal(w.length, 1);
  assert.match(w[0], /^step 2 shows a part with nothing said, so it flashes past: to back out between topics, show the section unzoomed on a step with one line about it/);
  const good = [{ show: 'meet-conn.html#room zoom', say: 'You on the left, Conn in the middle.' }, { say: 'Conn hands the work on.' }, { show: 'meet-conn.html#work', say: 'Next, how a request becomes work.' }, { show: 'meet-conn.html#work/p1 zoom', say: 'This was your request.' }];
  assert.deepEqual(await tourFocusWarnings(ctx, good), [], 'a line with no show stays on the zoomed part: fine');
});

test('B338: decks, short pages, canvases, sites and missing pages are not judged', async () => {
  assert.deepEqual(await tourFocusWarnings(ctx, [{ show: 'deck.html', say: 'a' }, { show: 'deck.html#2', say: 'b' }]), []);
  assert.deepEqual(await tourFocusWarnings(ctx, [{ show: 'short.html', say: 'a' }]), []);
  assert.deepEqual(await tourFocusWarnings(ctx, [{ drive: [{ do: 'play', frame: 'deck/01' }], say: 'a' }, { show: { url: 'https://example.com/a' }, say: 'b' }]), []);
  assert.deepEqual(await tourFocusWarnings(ctx, [{ show: 'gone.html', say: 'a' }, { show: 'memo.md', say: 'b' }]), []);
  assert.deepEqual(await tourFocusWarnings(ctx, [{ say: 'an answer on the page already there' }]), [], 'an insert with no show is not judged');
  assert.deepEqual(await tourFocusWarnings({}, [{ show: 'meet-conn.html', say: 'a' }]), [], 'no pages in the room: nothing to say');
});

test('B338: walkthrough.start and insert return the warnings; the play is never refused', () => {
  const a = src('server/actions.mjs');
  assert.match(a, /import \{ tourFocusWarnings \} from '\.\/tour-focus\.mjs';/);
  assert.match(a, /const warnings = await tourFocusWarnings\(ctx, d\.plan(?:, \{ pace: [^\n]*? \})?\)\.catch\(\(\) => \[\]\);\n\s+const warned = warnings\.length \? \{ warnings \} : \{\};\n\s+if \(a\.stage === true\) return \{ ok: true, walkthrough: w\.state, \.\.\.warned,/);
  assert.match(a, /return \{ ok: true, walkthrough: w\.state, \.\.\.warned, note: 'The room plays it/);
  // insert: read once the steps are in, nothing awaited before ctx.walk.insert (B131 review)
  const ins = a.slice(a.indexOf("name: 'walkthrough.insert'"), a.indexOf("name: 'walkthrough.remove'"));
  assert.ok(ins.indexOf('ctx.walk.insert(') < ins.indexOf('await tourFocusWarnings('), 'the insert happens first');
  assert.match(ins, /return s \? \{ ok: true, walkthrough: s, \.\.\.\(dropped \? \{ replaced: dropped \} : \{\}\), \.\.\.warned \}/);
});

test('B338: the rule, short, in the walkthrough.start and artifact.highlight descriptions (and docs/actions.md)', () => {
  const desc = (n) => ACTIONS.find((x) => x.name === n).description;
  const start = desc('walkthrough.start');
  assert.match(start, /On a page \(\.html, B338\): every step shows the exact part its line is about, zoomed \("plan\.html#costs zoom"\), never the whole page or a section around it/);
  assert.match(start, /a step shows the next section unzoomed \("plan\.html#risks"\) with one line about it, never a silent step; notes to keep go in comment\.add/);
  const hl = desc('artifact.highlight');
  assert.match(hl, /Walking someone through a page \(B338\): zoom into the exact part you are about to talk about \(highlight with its name, zoom: true\) before you speak, one or two sentences about what is on screen, then zoom: false before the next topic/);
  assert.match(hl, /Notes the human should keep go in comment\.add/);
  const docs = src('docs/actions.md');
  assert.ok(docs.includes('Walking someone through a page (B338)') && docs.includes('On a page (.html, B338)'), 'npm run docs was run');
});

test('B338: one section of the baseline skill holds the recipe; the job prompt, pages and the room block carry it', () => {
  const skill = src('skill/agent/SKILL.md');
  const sec = skill.slice(skill.indexOf('### Walking through a page (B338)'), skill.indexOf('## 3. Do not steal the stage'));
  assert.ok(sec.length > 200, 'the section sits in "Pick the right surface", before section 3');
  for (const re of [/\*\*Plan the path first\.\*\*/, /\*\*Zoom in, then speak\.\*\*/, /"plan\.html#costs zoom"/, /artifact\.highlight \{"highlight": "costs", "zoom": true\}/,
    /\*\*One or two sentences per part\*\*/, /Never describe what is not on screen/, /\*\*Zoom back out before moving on\.\*\*/, /artifact\.highlight \{"zoom": false\}/,
    /Never a silent step only to back out/, /comment\.add \{"part": "costs", "text": "\.\.\."\}/, /a proper zoom \.\.\. a clear view/])
    assert.match(sec, re);
  assert.match(skill, /\| To be walked through something on screen \| .*a page: zoom into each part first \(below\) \|/);
  const prompt = src('skill/agent/prompt.md'); // what a read-only job (Codex in the test room) is given
  assert.match(prompt, /- Walking through a page \(\.html, B338\): plan the path .* every step zooms into the exact part its line is about before it plays: \{"show": "plan\.html#costs zoom", "say": "\.\.\."\}/);
  assert.match(prompt, /never a silent step to back out\. Notes the human should keep go in "highlight" with a "note"\./);
  assert.ok(prompt.indexOf('Walking through a page') < prompt.indexOf('- The room block'), 'kept in the guide a remote agent gets too (before the room block rule)');
  assert.match(src('skill/agent/pages.md'), /give steps that zoom into the exact part each line is about before it plays: `\{"show":"plan\.html#prices zoom","say":"\.\.\."\}`/);
  assert.match(src('skill/agent/room-block.md'), /On a page \(`\.html`, B338\), each step shows the exact part its line is about, zoomed/);
});

test('B339: the gap under a caption\'s orb and name is about half (big and small); the floating one stays tight', () => {
  const c = app('components/call.tsx');
  assert.match(c, /\{tagged\(current, human\) && <div key=\{`tag:\$\{current\.who\}`\} className=\{cn\("m-fade", big \? "mb-1" : "mb-0\.5"\)\} data-caption-tag-row="">/);
  assert.doesNotMatch(c, /big \? "mb-4" : "mb-2"/);
  assert.match(c, /<div className="mb-0\.5" data-caption-tag-row="">\s*<CaptionTag who=\{turn\.who\} small still=\{still\} \/>/, 'the floating caption');
});

test('B340: while a tour runs, the bar docks in a band of its own at the stage\'s bottom edge, below the pane\'s pill', () => {
  assert.deepEqual(dock.TOUR_DOCK, { gap: 6 });
  assert.equal(dock.tourBand(), 38 + 12);
  assert.equal(dock.tourBand(62), 74, 'a bar a narrow stage wraps: the band grows with it');
  const a = app('components/artifacts.tsx');
  assert.match(a, /const docked = walking && !bareBoard;/);
  assert.match(a, /const lifted = !docked && pillsLifted\(\{ tour: walking, page: !!barPage, proposal: proposing \}\);/, 'the pills stay at the pane\'s foot, above the band');
  assert.match(a, /data-tour-band=\{docked \? "" : undefined\}\n\s+style=\{docked \? \{ paddingBottom: tourBand\(barHeight \|\| STAGE_BAR\.height\) \} : undefined\}/, 'the panes end above the band');
  assert.match(a, /<StageBar page=\{barPage\} lift=\{bareBoard \? BARE_PILL_TOP - STAGE_BAR\.bottom : 0\} docked=\{docked\} active=\{shown\} onHeight=\{setBarHeight\} \/>/);
  const b = app('components/stage-bar.tsx');
  assert.match(b, /style=\{\{ bottom: docked \? TOUR_DOCK\.gap : STAGE_BAR\.bottom \+ lift \}\} data-docked=\{docked \? "" : undefined\}/);
  assert.match(app('components/phone.tsx'), /<StageBar page=\{isBarPage\(current\) \? current : null\} tour=\{false\}/, 'the phone carries no tour in its bar: unchanged');
  // the band only moves the bar: the toolbar's own pill is not redesigned (B341 is later)
  assert.equal(dock.dockFloor(false), dock.DOCK_GAP);
});
