// B187 (16 Dec, Test 2): four host replies were 32% of the voice spend, their talk mostly uncached: the prune cut a
// little about every 2 minutes, and each cut sends the prompt cache back to the instructions and tools. A long call is
// replayed through the prune policy (logic.ts pruneCount) against the old one; the prune must be rare and deep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const L = await import('../app/src/lib/voice/logic.ts');

const BASE = 7_000; // instructions and tools
/** a call of `replies` host replies, each adding a human turn and a reply of `per` tokens each; prune is the policy */
function call(replies, per, prune) {
  const items = []; // [id, tokens]
  let n = 0; let prunes = 0; let maxTalk = 0; let uncached = 0; let input = 0;
  let cutAt = 0; // the first item deleted by the last prune: the cache holds the prefix before it
  for (let r = 0; r < replies; r++) {
    items.push([`h${n++}`, per], [`a${n++}`, per]);
    const talk = items.reduce((s, [, t]) => s + t, 0);
    maxTalk = Math.max(maxTalk, talk);
    input += BASE + talk;
    if (cutAt) { uncached += talk; cutAt = 0; } // the reply after a prune reads its whole talk uncached
    const k = prune(items.length, BASE + talk, BASE);
    if (k) { items.splice(0, k); prunes++; cutAt = 1; }
  }
  return { prunes, maxTalk, uncachedShare: uncached / input };
}
// the old policy: a third, past 8k, keeping 16 items
const OLD = (items, used, base) => (used > base + 8_000 ? Math.max(0, Math.min(Math.ceil(items / 3), items - 16)) : 0);

test('B187: the prune is rare and deep: a fraction of the cache misses of the old third-at-8k', () => {
  for (const per of [150, 350, 700]) {
    const old = call(150, per, OLD);
    const now = call(150, per, L.pruneCount);
    assert.ok(now.prunes * 3 <= old.prunes, `${per}/item: ${now.prunes} prunes vs ${old.prunes} before`);
    assert.ok(now.uncachedShare < old.uncachedShare / 2, `${per}/item: uncached share ${now.uncachedShare.toFixed(3)} vs ${old.uncachedShare.toFixed(3)}`);
    assert.ok(now.maxTalk <= L.TALK_MAX + 2 * per, 'the talk stays bounded (9 Dec: 25k unbounded)');
  }
  // never more than the keep floor deleted from a short talk; nothing below the watermark
  assert.equal(L.pruneCount(40, BASE + L.TALK_MAX, BASE), 0);
  assert.equal(L.pruneCount(10, BASE + 40_000, BASE), 0, 'never below KEEP_ITEMS');
  const k = L.pruneCount(100, BASE + 20_000, BASE);
  assert.ok(100 - k >= L.KEEP_ITEMS && (100 - k) * 200 <= L.TALK_KEEP + 200, 'cut down to about TALK_KEEP');
});

test('B187: session.ts prunes with this policy (its class needs a browser: read from its source)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../app/src/lib/voice/session.ts', import.meta.url), 'utf8');
  assert.match(src, /static TALK_TOKENS = TALK_MAX;/);
  assert.match(src, /const n = pruneCount\(this\.items\.length, used, this\.base\);/);
  assert.match(src, /used > \(this\.base \|\| 8_000\) \+ VoiceSession\.TALK_TOKENS\) this\.prune\(used\)/);
});
