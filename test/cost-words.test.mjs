// B91: the cost panel in plain words. Every part the ledger can name has a name and one line that says what it does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PART, SERVICE, minutes, money, partWords, serviceWords } from '../app/src/lib/cost-words.ts';
import { SERVICES } from '../server/usage.mjs';

test('B91: every service of the ledger has a plain name and says what it does', () => {
  assert.deepEqual(Object.keys(SERVICE).sort(), Object.keys(SERVICES).sort());
  for (const k of Object.keys(SERVICES)) {
    const [name, does] = serviceWords(k, 'Conn');
    assert.ok(name && does.endsWith('.'), k);
  }
  assert.equal(serviceWords('voice', 'Conn')[0], "Conn's voice");
  assert.deepEqual(serviceWords('new', 'Conn', 'A new one'), ['A new one', ''], 'a part this app does not know yet keeps the name the room gives it');
  for (const k of ['host', 'thin', 'keeper', 'captions', 'tts', 'job', 'session', 'report']) assert.ok(PART[k], k);
  assert.equal(partWords('thin', 'Conn'), 'Background helper');
});

test('B91: no word on the panel that only the code knows', () => {
  const shown = [...Object.keys(SERVICE).flatMap((k) => serviceWords(k, 'Conn')), ...Object.keys(PART).map((k) => partWords(k, 'Conn')), fs.readFileSync(new URL('../app/src/components/cost.tsx', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l) && />[^<{]{3,}</.test(l)).join('\n')].join('\n');
  assert.doesNotMatch(shown, /blended|list.price|thin host|keyed|ledger|API key|subagent|uncached|\bTTS\b/i);
});

test('B91: an amount as you would say it', () => {
  assert.deepEqual([0, 0.00002, 0.009, 0.0117, 0.119, 12.5].map(money), ['$0.00', 'under 1 cent', 'under 1 cent', '$0.01', '$0.12', '$12.50']);
  assert.deepEqual([0.4, 1, 1.52].map(minutes), ['24 min', '1 h', '1 h 31 min']);
});
