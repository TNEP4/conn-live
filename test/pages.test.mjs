// Pages (B99, docs/specs/b99-web-artifacts.md): names of parts across edits, anchors, declared controls, the frame's
// policy, streaming, and who wins when an agent directs the view.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-pages-'));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { readPage, annotate, resolveAnchor, findPart, outline, calc, shown, checkValue, stateOf, parse, textOf } = await import('../server/page-parts.mjs');
const { isApp, bodyOf, pageTitle } = await import('../server/pages.mjs');
const { validateDirectives } = await import('../server/directives.mjs');
const { startServer } = await import('../server/index.mjs');

const PAGE = `<header><h1>Move to yearly plans</h1><p>We should, by March.</p></header>
<section><h2>What it costs us</h2><p>The free trial is 14 days long. It converts at 12%.</p>
<div class="grid"><article class="pick"><h3>Option A <span class="tag">Our pick</span></h3><p>Cheaper for everyone.</p></article><article><h3>Option B</h3><p>Simple &amp; fast to ship.</p></article></div>
<table><caption>Prices</caption><thead><tr><th>Plan</th><th>Price a month</th></tr></thead><tbody><tr><td>Basic<td>$10<tr><td>Pro<td>$20</tbody></table></section>
<fieldset><legend>Try it</legend><label>Seats <input type="range" name="seats" min="1" max="100" value="25"></label><label><input type="radio" name="plan" value="29" checked> Monthly</label><label><input type="radio" name="plan" value="24"> Yearly</label><button name="big" data-set="seats=80; plan=24">Big team</button><output name="total" data-calc="seats * plan * 12" data-unit="$"></output></fieldset>
<figure><img src="money-flow.png" alt="How money moves through the product"></figure>
<pre><code>one
two
three</code></pre><details><summary>Risks</summary><p>Some.</p></details>`;
const names = (p) => p.parts.map((x) => x.name);

test('every part gets a short name with no help from the author', () => {
  const p = readPage(PAGE);
  for (const n of ['title', 'costs-us', 'option-a', 'option-b', 'prices', 'prices/pro', 'prices/pro/price-month', 'try', 'money-flow', 'code', 'risks', 'costs-us/p1']) assert.ok(names(p).includes(n), `${n} in ${names(p)}`);
  assert.equal(p.parts.find((x) => x.name === 'option-a').label, 'Option A'); // the tag beside it is not its name
  assert.equal(new Set(names(p)).size, names(p).length);
  const marked = annotate(PAGE, p.parts);
  assert.equal(marked.replace(/ data-part="[^"]*" data-kind="[^"]*"/g, ''), PAGE); // nothing else changes
  assert.match(outline(p), /prices \(table\) Prices \| rows: basic, pro \| columns: plan, price-month/);
});

test('HTML as models write it: left open, nested wrong, half written', () => {
  assert.equal(textOf(parse('<ul><li>a<li>b</ul>')).replace(/\s+/g, ' ').trim(), 'a b');
  assert.deepEqual(names(readPage('<section id="x"><h2>X</h2><p>one<p>two</section><section id="y"><h2>Y')), ['x', 'x/heading', 'x/p1', 'x/p2', 'y', 'y/heading']);
  for (const t of ['<', '<div', '<a href="x', '</p></p>', '<!-- open', '<p title="a>b">x</p>', '<table><td>1']) assert.doesNotThrow(() => readPage(t));
  assert.equal(textOf(parse('a &amp; b &#8364; <script>no()</script>')).trim(), 'a & b €');
});

test('a part keeps its name when its words, its order or its markup change', () => {
  const one = readPage(PAGE);
  const edits = {
    'a section put before': (h) => h.replace('<section>', '<section><h2>Why now</h2><p>Two teams asked.</p></section>\n<section>'),
    'the cards swapped': (h) => h.replace(/(<article class="pick">.*?<\/article>)(<article>.*?<\/article>)/, '$2$1'),
    'a card retitled': (h) => h.replace('<h3>Option B</h3>', '<h3>Pay as you go</h3>'),
    'the section given an id': (h) => h.replace('<section>', '<section id="money">'),
    'rows added above': (h) => h.replace('<tr><td>Basic', '<tr><td>Free<td>$0<tr><td>Basic'),
    'the picture moved up': (h) => { const f = /<figure>.*?<\/figure>/.exec(h)[0]; return f + h.replace(f, ''); },
  };
  for (const [what, edit] of Object.entries(edits)) {
    const two = readPage(edit(PAGE), one.memory);
    for (const n of ['costs-us', 'option-a', 'option-b', 'prices', 'prices/pro', 'prices/pro/price-month', 'money-flow', 'costs-us/p1']) {
      const r = resolveAnchor(two, { part: n }); assert.equal(r.how, 'exact', `${what}: ${n} is ${r.how}`);
      const text = two.parts.find((x) => x.name === r.part).text.replace(/\W+/g, ''); const was = one.parts.find((x) => x.name === n).text.replace(/\W+/g, '');
      if (!/card retitled|an id|section put|rows added/.test(what) && n !== 'costs-us') assert.equal(text, was, `${what}: ${n} is now other content`);
    }
  }
  const gone = readPage(PAGE.replace(/<article>.*?<\/article>/, ''), one.memory);
  assert.equal(resolveAnchor(gone, { part: 'option-b' }).how, 'gone');
  const other = readPage(PAGE.replace(/<article>.*?<\/article>/, '<article><h3>Wait a year</h3><p>Nothing changes until we know more about churn.</p></article>'), one.memory);
  assert.equal(resolveAnchor(other, { part: 'option-b' }).how, 'gone'); // a different card in its place is not it
  assert.equal(resolveAnchor(readPage(PAGE, gone.memory), { part: 'option-b' }).how, 'exact'); // a restore brings it back
});

test('words that changed: the comment follows them, then its part, and only then is gone', () => {
  const one = readPage(PAGE); const a = { part: 'costs-us/p1', quote: '14 days', prefix: 'The free trial is ', suffix: ' long. It converts' };
  assert.deepEqual([resolveAnchor(one, a).how, resolveAnchor(one, a).quote], ['exact', '14 days']);
  const r = resolveAnchor(readPage(PAGE.replace('14 days', '10 days'), one.memory), a);
  assert.deepEqual([r.how, r.part, r.quote], ['close', 'costs-us/p1', '10 days']);
  const whole = { part: 'costs-us/p1', quote: 'The free trial is 14 days long.' };
  assert.equal(resolveAnchor(readPage(PAGE.replace('The free trial is 14 days long.', 'The trial is now 14 days long for all.'), one.memory), whole).how, 'close');
  assert.equal(resolveAnchor(readPage(PAGE.replace('The free trial is 14 days long.', 'Nobody reads this.'), one.memory), whole).how, 'part');
  assert.equal(resolveAnchor(readPage('<p>Nothing left</p>', one.memory), whole).how, 'gone');
});

test('a part is found the way people say it', () => {
  const p = readPage(PAGE);
  for (const [said, is] of [['option b', 'option-b'], ['the second card', 'option-b'], ['the costs section', 'costs-us'], ['Prices', 'prices'], ['the pro row', 'prices/pro'], ['prices/pro', 'prices/pro'], ['code/2-3', 'code/2-3'], ['the picture', 'money-flow'], ['#risks', 'risks']]) assert.equal(findPart(p, said)?.name, is, said);
  assert.equal(findPart(p, 'the option'), null); // two fit: not guessed
  assert.equal(findPart(p, 'code/2-3').text, 'two\nthree');
});

test('controls are declared, checked, and their figures worked out without a script', () => {
  const p = readPage(PAGE); const c = (n) => p.controls.find((x) => x.name === n);
  assert.deepEqual(p.controls.map((x) => [x.name, x.kind]), [['seats', 'number'], ['plan', 'choice'], ['big', 'button'], ['risks', 'fold']]);
  assert.equal(stateOf(p).total, '$8,700'); assert.equal(stateOf(p, c('big').set).total, '$23,040');
  assert.equal(checkValue(c('plan'), 'yearly'), '24'); assert.equal(checkValue(c('seats'), '60'), 60); assert.equal(checkValue(c('risks')), 'open');
  assert.throws(() => checkValue(c('seats'), '500'), /between 1 and 100/); assert.throws(() => checkValue(c('plan'), 'weekly'), /29 \(Monthly\)/);
  assert.equal(calc('max(1, 2 + 3 * 4) - (1)', {}), 13); assert.equal(calc('a / 0', { a: 1 }), null);
  for (const bad of ['constructor(1)', 'seats; alert(1)', 'window', '__proto__', 'a b']) assert.equal(calc(bad, { seats: 1, a: 1, b: 2 }), null, bad);
  assert.equal(shown(3.2, '$'), '$3.20'); assert.equal(shown(12.5, '%'), '12.5%'); assert.equal(shown(-1200, '$'), '-$1,200');
});

test('what is a page, what is an app, and what an answer holds', () => {
  assert.equal(isApp(PAGE), false); assert.equal(isApp('<!doctype html><p>x'), true); assert.equal(isApp('<p>x</p><script>1</script>'), true);
  assert.equal(pageTitle('<header><h1>A &amp; <b>B</b></h1>'), 'A & B');
  assert.equal(bodyOf('```html\n<h1>x</h1>\n```\nbye'), '<h1>x</h1>'); assert.equal(bodyOf('<h1>x</h1>\n``', true), '<h1>x</h1>');
  assert.equal(bodyOf('<p>x</p>\nSources:\n- 12%: notes.md\n- 3: derived'), '<p>x</p>\n<p><small>Sources: 12%: notes.md; 3: derived</small></p>'); assert.equal(bodyOf('<p>x</p>\nSources:\n- 12%', true), '<p>x</p>');
  const bad = []; assert.deepEqual(validateDirectives({ steps: [{ show: 'plan.html#prices/pro', say: 'Here.' }, { show: 'plan.html#prices zoom', say: 'Closer.' }] }, bad)?.plan.map((s) => s.show), ['plan.html#prices/pro', 'plan.html#prices zoom']);
  assert.equal(validateDirectives({ show: '../x.html#a' }, bad), null);
});

// ---------- the room ----------
let S; let BASE; const CLOCK = { offset: 0, now: () => Date.now() + CLOCK.offset }; const DIR = path.join(TMP, 'room');
const call = async (name, args = {}, { by = 'neon', app = false } = {}) => { const r = await fetch(`${BASE}/api/do/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(app ? { Origin: BASE } : {}) }, body: JSON.stringify({ args, by }) }); return { status: r.status, body: await r.json() }; };
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]}: ${JSON.stringify(r.body)}`); return r.body; };
const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } throw new Error('timed out'); };
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Pages', room: { ack: false }, host: { shadow: false }, participants: [{ id: 'human', kind: 'human', name: 'Ana' }, { id: 'voice', kind: 'voice', name: 'Vox' }, { id: 'director', kind: 'agent', name: 'Dir', mode: 'director', role: 'director' }, { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'claude-code', voice: 'ash' }] }));
  for (let i = 0; i < 10 && !S; i++) { const port = 4560 + Math.floor(Math.random() * 20); try { S = await startServer({ dir: DIR, port, quiet: true, clock: CLOCK }); BASE = `http://127.0.0.1:${port}`; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('a page grows on the stage piece by piece and becomes one version', async () => {
  const sent = []; S.ctx.bus.tap((type, p) => { if (type === 'page') sent.push(p); });
  await ok('artifact.append', { name: 'plan.html', html: '<header><h1>Ship in March</h1></header>' });
  let a = (await ok('artifact.list')).artifacts.find((x) => x.id === 'plan.html'); assert.deepEqual([a.writing, a.version], [true, 0]); assert.equal(S.ctx.view.get().stage.tab, 'plan.html');
  assert.equal((await ok('artifact.page', { name: 'plan.html' })).html, '<header><h1>Ship in March</h1></header>'); // someone who joins now catches up
  assert.equal((await call('artifact.append', { name: 'plan.html', html: 'x' }, { by: 'director' })).status, 409);
  await S.ctx.artifacts.scan(); // the folder check does not mistake it for a removed file
  await ok('artifact.append', { name: 'plan.html', html: '<section id="why"><h2>Why</h2><p>Two teams asked.</p></section>', done: true });
  a = (await ok('artifact.list')).artifacts.find((x) => x.id === 'plan.html'); assert.deepEqual([a.writing, a.version, a.title], [undefined, 1, 'Ship in March']);
  assert.equal(sent.map((m) => m.text).join(''), fs.readFileSync(path.join(DIR, 'artifacts/plan.html'), 'utf8')); assert.equal(sent[1].at, sent[0].text.length);
});

test('comments sit on parts and words, follow an edit, and an agent edits one part alone', async () => {
  await ok('artifact.write', { name: 'prices.html', content: PAGE, open: true });
  const on = async (args) => (await ok('comment.add', { name: 'prices.html', ...args })).comment;
  const card = await on({ part: 'the second card', text: 'why not?' }); assert.deepEqual([card.anchor.part, card.anchor.quote], ['option-b', '']);
  await on({ part: 'money-flow', text: 'redraw' }); await on({ quote: '14 days', prefix: 'The free trial is ', suffix: ' long. It converts', text: 'too long' }); await on({ quote: 'the pro row', text: 'sure?' });
  assert.equal((await call('comment.add', { name: 'prices.html', part: 'nowhere', text: 'x' })).status, 404); assert.equal((await call('comment.add', { name: 'prices.html', text: 'x' })).status, 400);
  await ok('artifact.edit', { name: 'prices.html', part: 'costs-us/p1', find: '14 days', with: '10 days' });
  await ok('artifact.edit', { name: 'prices.html', part: 'option-b', html: '<h3>Option B, simpler</h3><p>Simple and fast to ship.</p>' });
  await ok('artifact.edit', { name: 'prices.html', part: 'costs-us', op: 'before', html: '<section id="first"><h2>First</h2></section>' });
  const { comments } = await ok('comment.list', { name: 'prices.html' });
  assert.deepEqual(comments.map((c) => [c.spot.part, c.spot.how, c.outdated]), [['option-b', 'exact', false], ['money-flow', 'exact', false], ['costs-us/p1', 'close', false], ['prices/pro', 'exact', false]]);
  assert.equal(comments[2].spot.quote, '10 days');
  assert.equal((await call('artifact.edit', { name: 'prices.html', part: 'option-b', find: 'not there', with: 'x' })).status, 404);
  const one = await ok('artifact.read', { name: 'prices.html', part: 'prices/pro' }); assert.match(one.html, /^<tr><td>Pro/);
  await ok('artifact.edit', { name: 'prices.html', part: 'option-b', op: 'remove' }); await until(async () => (await ok('comment.list', { name: 'prices.html' })).comments[0].outdated);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'artifacts/.pages/prices.html.json'), 'utf8')).version, 5); // the names are kept beside the file, which nobody rewrites
  assert.ok(!fs.readFileSync(path.join(DIR, 'artifacts/prices.html'), 'utf8').includes('data-part'));
});

test('an agent points, zooms and resizes by name; the human wins for 20 seconds', async () => {
  CLOCK.offset += 30_000; const st = () => { const { highlight, zoom, text } = S.ctx.view.get().stage; return [highlight, zoom, text]; };
  await ok('artifact.highlight', { highlight: 'prices', zoom: true }); assert.deepEqual(st(), ['prices', 'prices', 1]);
  await ok('artifact.highlight', { highlight: 'the pro row' }); assert.deepEqual(st(), ['prices/pro', 'prices', 1]); // inside the zoom: it stays
  await ok('artifact.highlight', { text: 'bigger' }); assert.deepEqual(st(), ['prices/pro', 'prices', 1.2]);
  await ok('artifact.highlight', { highlight: 'option-a' }); assert.deepEqual(st(), ['option-a', null, 1.2]); // elsewhere: out of the zoom
  assert.equal((await call('artifact.highlight', { highlight: 'nothing like it' })).status, 404); assert.equal((await call('artifact.highlight', {})).status, 400);
  await ok('view.moved', { how: 'scrolled' }, { by: 'human', app: true });
  const r = await ok('artifact.highlight', { highlight: 'prices', zoom: true }); assert.equal(r.applied, false); assert.match(r.note, /last 20 s/); assert.equal(S.ctx.view.proposals().at(-1).summary, 'zoom into prices');
  S.ctx.lastHuman = { text: 'ok, zoom on the prices', at: Date.now() + 5 }; assert.equal((await ok('artifact.highlight', { highlight: 'prices', zoom: true })).applied, true); // he asked, after he moved
  S.ctx.lastHuman = null; CLOCK.offset += 21_000; assert.equal((await ok('artifact.highlight', { zoom: false })).applied, true); assert.equal(st()[1], null);
  await ok('artifact.write', { name: 'memo2.md', content: '# Memo' }); assert.equal((await call('artifact.highlight', { name: 'memo2.md', zoom: true })).status, 400);
});

test('an agent uses the controls a page declares and reads what comes of it', async () => {
  CLOCK.offset += 30_000; const use = (args, who) => ok('artifact.use', { name: 'prices.html', ...args }, who);
  assert.deepEqual((await use({ control: 'seats', value: '60' })).state, { seats: 60, plan: '29', risks: 'closed', total: '$20,880' });
  assert.equal((await use({ control: 'Big team' })).state.total, '$23,040');
  assert.match((await ok('artifact.parts', { name: 'prices.html' })).parts, /seats \(number\) Seats: 1 to 100 = 80/);
  assert.equal((await call('artifact.use', { name: 'prices.html', control: 'seats', value: '9000' })).status, 400); assert.match((await call('artifact.use', { name: 'prices.html', control: 'delete' })).body.error, /Its controls: seats/);
  await use({ control: 'seats', value: '10' }, { by: 'human', app: true }); const r = await use({ control: 'seats', value: '99' }); assert.deepEqual([r.applied, r.state.seats], [false, 10]); // his hand is on it
});

test('the frame can reach nothing: no origin, no script of the page, no network; a scripted page only ever comes caged', async () => {
  const get = async (p, headers = {}) => { const r = await fetch(BASE + p, { headers }); return { status: r.status, csp: r.headers.get('content-security-policy'), dns: r.headers.get('x-dns-prefetch-control'), text: await r.text() }; };
  const f = await get('/page-frame'); assert.match(f.csp, /^sandbox allow-scripts; default-src 'none'/); assert.match(f.csp, /script-src 'nonce-/); assert.doesNotMatch(f.csp, /unsafe-inline'; base|allow-same-origin|http/); assert.ok(!f.text.includes(S.token)); assert.equal(f.dns, 'off');
  const one = await get('/page/prices.html'); assert.match(one.csp, /sandbox allow-scripts/); assert.match(one.text, /data-part=\\"option-a/); assert.ok(!/<article/.test(one.text)); // it travels as data, and is drawn by the room's own code
  await ok('artifact.write', { name: 'app.html', content: '<p id="x">hi</p><script>document.title = 1</script>' });
  const tab = await get('/page/app.html'); assert.ok(tab.csp.includes(`frame-src ${BASE}/page-raw/;`), tab.csp); assert.match(tab.text, /sandbox="allow-scripts"/); assert.ok(!tab.text.includes('document.title'));
  assert.equal((await get('/page-raw/app.html')).status, 403); // typed in an address bar: no
  const raw = await get('/page-raw/app.html', { 'Sec-Fetch-Dest': 'iframe' }); assert.match(raw.csp, /sandbox allow-scripts; default-src 'none'/); assert.ok(raw.text.includes('document.title') && !raw.text.includes(S.token));
  assert.equal((await get('/page-raw/prices.html', { 'Sec-Fetch-Dest': 'iframe' })).status, 404);
  for (const p of ['/artifacts/app.html', '/artifacts/prices.html']) assert.match((await get(p)).csp, /^sandbox; default-src 'none'/); // the file itself runs nothing
  assert.equal((await get('/page/memo2.md')).status, 404); assert.equal((await get('/page/..%2Fconfig.json')).status, 404); assert.equal((await get('/page-raw/..%2Fconfig.json', { 'Sec-Fetch-Dest': 'iframe' })).status, 404);
});

test("an engine's answer after ---PAGE--- goes to the stage as it is typed; the chat gets the words before it", async () => {
  CLOCK.offset += 30_000; const sent = []; S.ctx.bus.tap((type, p) => { if (type === 'page' && p.by === 'neon') sent.push(p); });
  const { job_id } = await ok('agent.ask', { agent: 'neon', question: 'Make me a page FAKEPAGE about trials' }, { by: 'director' });
  const a = await until(async () => (await ok('artifact.list')).artifacts.find((x) => x.id === 'trials-work.html' && !x.writing));
  assert.deepEqual([a.version, a.writer, a.title], [1, 'neon', 'Trials work']); assert.ok(sent.length >= 2, `${sent.length} pieces`);
  assert.equal(fs.readFileSync(path.join(DIR, 'artifacts/trials-work.html'), 'utf8').trim(), '<header><h1>Trials work</h1><p>Keep them.</p></header>\n<section id="why"><h2>Why</h2><p>They convert.</p></section>');
  const card = await until(() => S.ctx.chatList().find((m) => m.id === `job-${job_id}` && m.status === 'done')); assert.ok(!card.text.includes('<header>')); assert.match(card.text, /Here is the page/);
  assert.ok(!fs.readFileSync(path.join(DIR, `jobs/${job_id}.jsonl`), 'utf8').includes('stream_event'));
});

test('a page written before the last message is kept, without the words that follow it', async () => {
  CLOCK.offset += 30_000; const n = (await ok('artifact.list')).artifacts.length;
  await ok('agent.ask', { agent: 'neon', question: 'Make me another page FAKEPAGETHEN' }, { by: 'director' });
  const a = await until(async () => (await ok('artifact.list')).artifacts.find((x) => x.id === 'trials-work-2.html' && !x.writing));
  assert.equal((await ok('artifact.list')).artifacts.length, n + 1); const html = fs.readFileSync(path.join(DIR, 'artifacts', a.id), 'utf8');
  assert.match(html, /They convert\.<\/p><\/section>\s*$/); assert.ok(!html.includes('All checked'));
});

test('a walkthrough steps through the parts of a page while it speaks', async () => {
  CLOCK.offset += 30_000; const { show } = await import('../server/directives.mjs'); S.ctx.paintMs = 0;
  assert.deepEqual(await show(S.ctx, 'neon', 'prices.html#prices zoom', { asked: true }), { ok: true, applied: true });
  assert.deepEqual([S.ctx.view.get().stage.tab, S.ctx.view.get().stage.highlight, S.ctx.view.get().stage.zoom], ['prices.html', 'prices', 'prices']);
  const seen = []; S.ctx.bus.tap((type, p) => { if (type === 'view') seen.push(p.view.stage.highlight); });
  await ok('walkthrough.start', { steps: [{ show: 'prices.html#option-a' }, { show: 'prices.html#prices/pro' }, { show: 'prices.html#money-flow' }] });
  await until(() => seen.includes('money-flow')); assert.deepEqual(seen.filter((x, i) => x && x !== seen[i - 1]), ['option-a', 'prices/pro', 'money-flow']);
});

// ---------- Codex review of round 5 (findings 3, 4, 11, 15, 16, 18) ----------
const file = (n) => fs.readFileSync(path.join(DIR, 'artifacts', n), 'utf8');
test('3. the media of a page are what its markup declares, nothing a script names', () => {
  const p = readPage('<img src="a.png"><figure><img src="./b.jpg" alt="x"></figure><video src="c.mp4" poster="d.png"></video><img src="https://x.test/e.png"><img src="../f.png"><img src="data:image/png;base64,AA"><!-- <img src="g.png"> --><script>const s = \'<img src="h.png">\';</script><img src="notes.md">');
  assert.deepEqual(p.media.map((m) => m.name), ['a.png', 'b.jpg', 'c.mp4', 'd.png']);
});

test('4. what a scripted page says is the page\'s word: never in the human\'s name, only what it declares', async () => {
  CLOCK.offset += 60_000; const P_ = { by: 'human', app: true };
  await ok('artifact.write', { name: 'own.html', content: '<label>Seats <input type="range" name="seats" min="1" max="9" value="2"></label><output name="sum">0</output><script>1</script>' });
  assert.equal((await call('artifact.use', { name: 'own.html', control: 'seats', value: '9' }, P_)).status, 400); // no change of a scripted page is filed under his name
  const since = S.ctx.bus.seq; await ok('artifact.report', { name: 'own.html', state: { seats: '500', sum: '70', made_up: 'x' } }, P_);
  assert.deepEqual((await ok('artifact.page', { name: 'own.html' })).state, { sum: '70' }); // 500 is no value it takes, made_up no name it has
  assert.equal((await ok('artifact.use', { name: 'own.html', control: 'seats', value: '4' })).applied, true); // its word alone starts no veto
  await ok('view.moved', { name: 'own.html', ago_ms: 5000 }, P_); await ok('artifact.report', { name: 'own.html', state: { seats: '6' } }, P_); assert.equal((await ok('artifact.use', { name: 'own.html', control: 'seats', value: '4' })).applied, false); // the room saw him: it does
  CLOCK.offset += 15_100; await ok('artifact.report', { name: 'own.html', state: { seats: '7' } }, P_); assert.equal((await ok('artifact.use', { name: 'own.html', control: 'seats', value: '6' })).applied, true); // for 20 s from his hand, whatever the page goes on saying
  const said = S.ctx.bus.recent.filter((e) => e.seq > since && e.tag === 'PAGE'); assert.deepEqual(said.map((e) => [e.src, e.text]), [['neon', 'Neon set seats to 4 in own.html'], ['system', 'own.html now shows seats 6'], ['neon', 'Neon set seats to 6 in own.html']]);
});

test('11. an edit of a large page keeps all of it, or changes nothing', async () => {
  const tail = `<section id="end"><h2>End</h2><p>The last words.</p></section>`; const big = `<header><h1>Big</h1></header>\n<section id="first"><h2>First</h2><p>Hello.</p></section>\n<section id="long"><h2>Long</h2>${`<p>${'filler words here '.repeat(250)}</p>\n`.repeat(300)}</section>\n${tail}\n`;
  assert.ok(big.length > 1.3e6); await ok('artifact.write', { name: 'big.html', content: big });
  await ok('artifact.edit', { name: 'big.html', part: 'first', find: 'Hello.', with: 'Good day.' }); assert.equal(file('big.html'), big.replace('Hello.', 'Good day.'));
  const v = S.ctx.artifacts.find('big.html').version; const r = await call('artifact.edit', { name: 'big.html', part: 'long', op: 'append', html: '<p>more</p>' }); assert.equal(r.status, 413); assert.match(r.body.error, /nothing was changed/); assert.equal(S.ctx.artifacts.find('big.html').version, v); assert.ok(file('big.html').trim().endsWith(tail));
  assert.ok((await ok('artifact.page', { name: 'big.html' })).html.includes('The last words.')); // and all of it is shown
  const pic = `<header><h1>Pic</h1></header><figure><img alt="p" src="data:image/png;base64,${'A'.repeat(300_000)}"></figure><section id="after"><h2>After</h2></section>`; assert.deepEqual(readPage(pic).parts.map((p) => p.name), ['title', 'p', 'after', 'after/heading']); // a picture inside the page is one tag, not words
});

test('15. a page that changed while an agent was writing it stays; the agent\'s is kept beside it', async () => {
  const H = { by: 'human', app: true }; const start = (name) => ok('artifact.append', { name, html: '<header><h1>Mine</h1></header>' });
  await ok('artifact.write', { name: 'race.html', content: '<h1>First</h1>' }); await start('race.html');
  const sent = []; S.ctx.bus.tap((type, p) => { if (type === 'page' && p.name === 'race.html') sent.push(p); });
  await ok('artifact.write', { name: 'race.html', content: '<h1>His</h1>', base_version: 1 }, H); await ok('artifact.append', { name: 'race.html', html: '<p>more</p>' }); await new Promise((r) => setTimeout(r, 150)); assert.equal(sent.length, 0); // nor does it draw over his on screen
  assert.equal((await ok('artifact.page', { name: 'race.html' })).html.includes('His'), true);
  const r = await ok('artifact.append', { name: 'race.html', html: '<p>end</p>', done: true }); assert.equal(r.artifact.id, 'race-neon.html'); assert.match(r.note, /that version stays/);
  assert.equal(file('race.html'), '<h1>His</h1>'); assert.equal(file('race-neon.html'), '<header><h1>Mine</h1></header><p>more</p><p>end</p>');
  assert.equal((await call('artifact.append', { name: 'race.html', html: 'x' })).status, 409); // he wrote it last: read it first
  assert.equal((await call('artifact.append', { name: 'race.html', html: 'x', base_version: 1 })).status, 409);
});

test('15. a write that fails keeps the draft; a page left half written is kept, marked, and never over a finished one', async () => {
  await ok('artifact.append', { name: 'disk.html', html: '<h1>Kept</h1>' }); const { write } = S.ctx.store; S.ctx.store.write = async (k, ...a) => { if (k === 'artifacts/disk.html') throw new Error('disk full'); return write(k, ...a); };
  assert.equal((await call('artifact.append', { name: 'disk.html', html: '<p>a</p>', done: true })).status, 500); S.ctx.store.write = write;
  assert.equal((await ok('artifact.append', { name: 'disk.html', html: '<p>b</p>', done: true })).artifact.version, 1); assert.equal(file('disk.html'), '<h1>Kept</h1><p>a</p><p>b</p>');
  await ok('artifact.write', { name: 'half.html', content: '<h1>Whole</h1>' }); await ok('artifact.append', { name: 'half.html', html: '<h1>Half</h1><p>some <b' }); const a = await S.ctx.pages.unfinished('half.html');
  assert.equal(file('half.html'), '<h1>Whole</h1>'); assert.equal(a.id, 'half-neon.html'); assert.match(file('half-neon.html'), /^<h1>Half<\/h1><p>some\n<aside class="warn"><h3>Unfinished/);
  await ok('artifact.append', { name: 'long.html', html: `<h1>L</h1>${'x'.repeat(1_000_000)}` }); assert.equal((await call('artifact.append', { name: 'long.html', html: 'y'.repeat(100_000) })).status, 413); const l = await ok('artifact.append', { name: 'long.html', html: '', done: true }); assert.match(file(l.artifact.id).slice(-200), /Unfinished/); // cut short is said, not hidden
});

test('15. an engine\'s answer is about the version it read: a page or a doc he changed meanwhile is not overwritten', async () => {
  for (const [name, ext, his] of [['trials-work-mine.html', 'html', '<h1>His page</h1>'], ['memo-mine.md', 'md', '# His memo']]) {
    await ok('artifact.write', { name, content: ext === 'md' ? '# Mine' : '<h1>Mine</h1>' }); const v = S.ctx.artifacts.find(name).version; const { agentJob, landResult, namedAgent } = await import('../server/named-agents.mjs'); const p = namedAgent(S.ctx, 'neon');
    const task = { id: 't99', ask: 'revise it', from: 'human', to: 'neon', context: { artifact: name }, expects: { kind: 'edit', artifact: name } }; const spec = agentJob(S.ctx, p, { ask: 'revise it', by: 'human', task });
    await ok('artifact.write', { name, content: his, base_version: v }, { by: 'human', app: true });
    const answer = ext === 'md' ? `Done.\n---DOC---\n# Mine again\n\n${'words '.repeat(150)}` : 'Done.\n---PAGE---\n<header><h1>Mine again</h1></header>\n'; if (ext === 'html') spec.pen.text(answer);
    const r = await landResult(S.ctx, p, task, answer, spec.pen); assert.equal(file(name), his, `${name} was overwritten`); assert.equal(r.artifact, name.replace('.', '-neon.')); assert.match(file(r.artifact), /Mine again/); assert.match(r.summary, /was changed while I was writing/);
  }
});

test('16. his hand on a control holds, whatever else he asks to see', async () => {
  CLOCK.offset += 60_000; await ok('artifact.use', { name: 'prices.html', control: 'seats', value: '10' }, { by: 'human', app: true });
  S.ctx.lastHuman = { text: 'show me the roadmap please', at: Date.now() + 5 }; assert.equal((await ok('artifact.use', { name: 'prices.html', control: 'seats', value: '99' })).applied, false);
  CLOCK.offset += 60_000; const { use } = S.ctx.pages; const all = await Promise.all([use('prices.html', 'seats', '20', 'human'), ...[31, 32, 33].map((v) => use('prices.html', 'seats', String(v), 'neon'))]); // all at once: after his, none
  assert.deepEqual(all.slice(1).map((x) => x.applied), [false, false, false]); assert.equal((await ok('artifact.page', { name: 'prices.html' })).state.seats, 20); S.ctx.lastHuman = null;
});

test('18. a page of any size or shape is read without holding the room', () => {
  const W = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi'.split(' '); const w = (i, k) => W[(i * 7 + k * 3) % W.length];
  const cards = (v) => Array.from({ length: 1000 }, (_, i) => `<article><p>${v} common words that all of these blocks share ${w(i, 1)} ${w(i, 2)} ${i % 50}</p></article>`).join('\n'); const lines = (v) => Array.from({ length: 4000 }, (_, i) => `<p>${v} paragraph with shared words ${w(i, 1)} ${w(i, 2)} ${i % 40}</p>`).join('\n');
  const quick = (what, f) => { const t = performance.now(); const r = f(); const ms = performance.now() - t; assert.ok(ms < 700, `${what}: ${Math.round(ms)} ms`); return r; }; // it was 3 s, 16 s and more than half a minute
  const a = readPage(cards('a')); const b = quick('1000 cards reworded', () => readPage(cards('b'), a.memory)); assert.equal(b.parts.filter((p) => a.parts.some((q) => q.name === p.name)).length, a.parts.length); // and they keep their names
  const c = readPage(lines('a')); quick('4000 paragraphs reworded', () => readPage(lines('b'), c.memory)); quick('200 comments', () => { for (let i = 0; i < 200; i++) resolveAnchor(b, { part: 'nope', quote: `nowhere to be found ${i}` }); });
  for (const bit of ['<a', '<', '<!--', '<h1>', '<div>', '"<a "', '](', '<a "']) quick(`"${bit}" again and again`, () => { const h = bit.repeat(60_000); readPage(h); isApp(h); pageTitle(h); bodyOf(h); annotate(h, readPage(h).parts); });
});

test('4. the room works out when he used a frame from its own observations alone', async () => {
  const { inputEdges } = await import('../app/src/lib/frame-input.ts'); const run = (steps) => { const e = inputEdges(); return steps.map(([what, now]) => (what === 'own' ? (e.own(now), '-') : e.tick(what, now))); };
  assert.deepEqual(run([[true, 1000], [true, 4000], [false, 9000]]), [0, null, 5000]); // a click in the frame, another at 4000
  assert.deepEqual(run([['own', 1000], [true, 1050], [false, 6050]]), ['-', null, null]); // his click was in the room
  assert.deepEqual(run([['own', 1000], [true, 1050], [false, 8000]]), ['-', null, 5000]); // in the room, then in the frame at 3000
  assert.deepEqual(run([[true, 1000], ['own', 3000], [false, 8050]]), [0, '-', null]); // in the frame, then in the room: nothing new
});
