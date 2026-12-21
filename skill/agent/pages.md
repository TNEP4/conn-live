# Pages: the room's light, good-looking format

Make a page when someone will **look** at it: a decision, a comparison, a plan, an explanation, a brainstorm. Text to edit or copy (a memo, an email) stays a doc. Real product design stays in Marver.

**Writing one.** Answer with your spoken line, then a line with only `---PAGE---`, then the HTML (a live session sends the same HTML with `artifact.append`). The human sees it appear as you type, so the top comes first and must already say the answer.

Write plain HTML, the inside of the body only. No `<html>`, `<head>`, `<style>`, `<script>`, colours, fonts or sizes: the room supplies the look, light and dark, phone and wide.

Shape: one `<header>` with the conclusion as `<h1>` (at most 9 words, a claim, not a topic) and one `<p>` of one or two sentences. Then 2 to 5 `<section id="costs"><h2>Short heading</h2>...</section>`. The heading sits left, the content right. Pick the form that fits each section, and vary it:

| For | Write |
|---|---|
| 2 to 4 key figures | `<dl class="facts"><div><dt>a year, all in</dt><dd>$14,400</dd></div>...</dl>` |
| Options side by side | `<div class="grid"><article><h3>Option A</h3><p>...</p><ul><li class="yes">...<li class="no">...</ul></article><article class="pick"><h3>Option B <span class="tag pick">Our pick</span></h3>...</article></div>`, `pick` on one only |
| Facts across options | `<table>` with a `<caption>`, `<thead>`, `<tbody>`; `class="num"` when it is figures; `class="pick"` on the winning cells or row |
| A plan | `<ol class="steps"><li class="now"><time>Mon 14</time><h3>...</h3><p>...</p></li>...</ol>` (`done`, `now`, or nothing) |
| Amounts to compare | `<figure class="chart"><figcaption>What it shows</figcaption><div class="bars"><div style="--v:62" class="pick"><span>Label</span><b>62%</b></div>...</div></figure>` (`--v` from 0 to 100) |
| The one thing not to miss | `<aside class="warn"><h3>...</h3><p>...</p></aside>` (`pick`, `good`, `warn`, `bad`) |
| A drawing | `<figure><svg viewBox="0 0 640 240" aria-label="...">...</svg><figcaption>...</figcaption></figure>`, only with `var(--ink)`, `var(--soft)`, `var(--line)`, `var(--fill)`, `var(--accent)` |
| A picture or a clip in the room | `<figure><img src="its-name.png" alt="..."></figure>`, `<video src="its-name.mp4" controls>` |
| Code, a quote, detail on demand | `<pre><code>`, `<blockquote>`, `<details><summary>` |
| Something to try | `<fieldset><legend>Try it</legend><label>Seats <input type="range" name="seats" min="1" max="200" value="25"></label> <label><input type="radio" name="price" value="29" checked> Monthly</label> <label><input type="radio" name="price" value="24"> Yearly</label> <button name="big" data-set="seats=150; price=24">Big team</button> <p>A year <output name="total" data-calc="seats * price * 12" data-unit="$"></output></p></fieldset>` (`data-when="price=24"` on anything shows it for that choice only) |

Good pages: few words, plain and specific. Each fact once. One `pick` a page. No card inside a card, no emoji, no small label above a heading, no closing summary. Real figures only, each with its source in a `<small>`; nothing after the last tag. `data-accent="green"` (`clay`, `plum`, `teal`) on the header changes the one colour when the subject has one.

## Once it is on screen

Every part has a name: sections and cards by theirs (`costs`, `option-b`), and inside them `prices/pro` (a row), `prices/pro/cost` (a cell), `setup/3-7` (lines of code), `costs/p2` (a paragraph). `artifact.parts` lists them, and the controls. The page on stage is the default, so `name` is only for another one.

| To | Do |
|---|---|
| See what there is | `artifact.parts {}`, then `artifact.read {"name":"plan.html","part":"costs"}` for one |
| Point, and bring the view there | `artifact.highlight {"highlight":"prices/pro"}` |
| Fill the screen with it, and back out | `artifact.highlight {"highlight":"prices","zoom":true}`, `{"zoom":false}` |
| Change the text size | `artifact.highlight {"text":"bigger"}` |
| Comment | `comment.add {"part":"money-flow","text":"..."}`, or `"quote"` for words |
| Press, pick, slide, fill | `artifact.use {"control":"seats","value":"60"}` gives back every value and result |
| Change one part | `artifact.edit {"part":"costs","find":"14 days","with":"10 days"}`, or `"html"` for all of it |
| Write in pieces | `artifact.append {"name":"plan.html","html":"<header>..."}`, then each section, `"done":true` with the last. Over an existing page add `"base_version"` |

**The human wins.** When they scroll or click, your move stops and the next ones are suggestions for 20 seconds. Keep talking; do not fight for the view. To walk them through a page, give steps that zoom into the exact part each line is about before it plays: `{"show":"plan.html#prices zoom","say":"..."}`, a new topic on its section unzoomed (`"plan.html#costs"`) with one line, notes to keep as comments. The recipe: [SKILL.md](SKILL.md), "Walking through a page".
