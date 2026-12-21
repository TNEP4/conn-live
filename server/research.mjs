// Research memory. research/r<n>.json records are the truth (question, quick answer, deep verification, verdict);
// research/index.md is generated from them. Quick answers come from a provider in seconds; a deep verification
// job on the room's runtime follows, deduplicated by normalized question (also while in flight). A cache hit says
// the verified correction when the check found one. Failed or interrupted checks stay unverified and are retried.
import path from 'node:path';
import { quickSearch } from './providers.mjs';
import { err, readOnlyRoot } from './store.mjs';

export const norm = (q) => String(q || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function parseVerdict(text) {
  const t = String(text || '');
  const v = (t.match(/VERDICT:\s*\**\s*(confirms|adds|changes|nothing[- ]new)/i) || [])[1];
  return {
    verdict: v ? v.toLowerCase().replace(' ', '-') : null,
    delta: ((t.match(/DELTA:\s*(.+)/i) || [])[1] || '').trim(),
    sources: [...new Set(t.match(/https?:\/\/[^\s)>\]"']+/g) || [])].map((url) => ({ url })),
    answer: t.replace(/^\s*(VERDICT|DELTA):.*$/gim, '').trim(),
  };
}

export async function createResearch(ctx) {
  const { store, bus } = ctx;
  const iso = () => new Date(ctx.now()).toISOString();
  const records = new Map();
  for (const f of await store.list('research')) {
    if (!/^r\d+\.json$/.test(f)) continue;
    try { const r = await store.readJson(`research/${f}`); if (r?.id) records.set(r.id, r); } catch (e) { bus.emit('system', 'ERROR', `research/${f} skipped: ${e.message}`); }
  }
  let seq = [...records.keys()].reduce((m, id) => Math.max(m, Number(id.slice(1))), 0);
  const status = (r) => (r.deep?.status === 'done' ? r.deep.verdict || 'checked' : r.deep?.status === 'failed' ? 'unverified (check failed)' : r.deep ? `checking (${r.deep.status})` : 'unverified');
  const verifyOn = () => ctx.config.research.verify !== false;
  const inflight = new Map(); // normalized question -> Promise<record>: concurrent identical questions share one search

  // update(id, fn): records are immutable; the next one is written, then it replaces the old one
  const update = (id, fn) => store.serial(`research/${id}.json`, async () => {
    const next = fn(records.get(id));
    await store.writeJson(`research/${id}.json`, next, { held: true });
    records.set(id, next);
    // updates of different records run concurrently: the index is built from the records as they are when it is
    // written, one write at a time, so an older view never lands last
    await store.serial('research/index.md', async () => {
      const rows = [...records.values()].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
        .map((x) => `- [${x.id}](${x.id}.json) ${x.quick?.at?.slice(0, 10) || ''} **${status(x)}** ${x.question.replace(/\s+/g, ' ')}`);
      await store.write('research/index.md', `# Research - ${ctx.config.title}\n\n${rows.join('\n')}\n`, { held: true });
    });
    bus.push('research', { record: next });
    return next;
  });
  // a verification the last server run never finished is failed now, so it can be retried
  for (const r of [...records.values()]) {
    if (['queued', 'running'].includes(r.deep?.status)) await update(r.id, (x) => ({ ...x, deep: { ...x.deep, status: 'failed', error: 'interrupted: the server restarted', at: iso() } }));
  }

  // a matching record from an earlier session, only through explicit memory_roots, read through the store's
  // confinement (no symlinks below a root, records at most 256 KB)
  async function fromMemory(n) {
    for (const dir of ctx.config.memory_roots) {
      const root = readOnlyRoot(dir); if (!root) continue;
      for (const prefix of ['research', '.']) {
        for (const f of (await root.list(prefix).catch(() => [])).filter((x) => /^r\d+\.json$/.test(x))) {
          const key = prefix === '.' ? f : `${prefix}/${f}`;
          try { const r = await root.readJson(key, { max: 256 * 1024 }); if (r?.norm === n && r.quick) return { ...r, file: path.join(root.root, key) }; } catch { /* skip */ }
        }
      }
    }
    return null;
  }

  // what the room hears: a verified correction replaces the first answer
  function reply(r, extra = {}) {
    const d = r.deep || {};
    const corrected = d.status === 'done' && d.verdict === 'changes';
    return { id: r.id, answer: corrected ? d.delta || d.answer : r.quick.answer, sources: corrected && d.sources?.length ? d.sources : r.quick.sources,
      verification: status(r), ...(corrected ? { corrected: true, earlier_answer: r.quick.answer } : {}),
      ...(d.status === 'done' && d.verdict === 'adds' && d.delta ? { more: d.delta } : {}), ...extra };
  }

  async function quick({ query }, by) {
    ctx.requireLive();
    const question = String(query).replace(/\s+/g, ' ').trim();
    const n = norm(question);
    const said = ctx.config.participants.find((p) => p.id === by)?.kind === 'voice';
    let r = [...records.values()].find((x) => x.norm === n) || (inflight.has(n) ? await inflight.get(n) : null);
    if (r) {
      if (said && !r.said_in_room) r = await update(r.id, (x) => ({ ...x, said_in_room: true }));
      if (verifyOn() && (!r.deep || r.deep.status === 'failed')) r = await verify(r); // a failed check is retried
      return reply(r, { cached: true });
    }
    const p = fresh(question, n, by, said).finally(() => inflight.delete(n));
    inflight.set(n, p);
    r = await p;
    return reply(r, r.deep?.status === 'queued' ? { note: 'Say it as a first look; a deeper check is running and lands later if it adds or changes anything.' } : {});
  }
  async function fresh(question, n, by, said) {
    const mem = await fromMemory(n);
    const t0 = Date.now();
    const q = mem ? { ...mem.quick, from_memory: mem.file } : await quickSearch({ provider: ctx.config.research.provider, model: ctx.config.research.model, query: question });
    const id = `r${++seq}`;
    let r = await update(id, () => ({ id, question, norm: n, asked_by: by,
      quick: { answer: q.answer, sources: q.sources || [], at: iso(), provider: q.provider, ...(q.from_memory ? { from_memory: q.from_memory } : {}) },
      deep: mem?.deep?.status === 'done' ? { ...mem.deep } : null, said_in_room: said }));
    bus.emit(by, 'WEB', `${id} quick (${q.provider || 'memory'}, ${Date.now() - t0}ms): ${question} -> ${q.answer}`, { dur: `${Date.now() - t0}ms`, data: { research: id, question, answer: q.answer, sources: r.quick.sources } });
    if (!r.deep && verifyOn()) r = await verify(r);
    return r;
  }

  // the deep job: one per normalized question; an admission failure is persisted as a failed check
  async function verify(r) {
    const b = ctx.config.brain;
    let job;
    try {
      job = ctx.jobs.start({
        runtime: b.runtime, model: b.model, by: r.asked_by, agent: ctx.directorId, label: `verify ${r.id}: ${r.question}`,
        task: `Verify research ${r.id}: ${r.question}`,
        prompt: [
          `You are verifying a quick web answer given during a LIVE conversation ("${ctx.config.title}"). Work strictly read-only.`,
          `Question: ${r.question}`, `Quick answer already said in the room: ${r.quick.answer}`,
          `Quick sources: ${r.quick.sources.map((s) => s.url).join(', ') || '(none)'}`,
          'Check it against primary sources. Reply in this exact shape:',
          'VERDICT: confirms | adds | changes | nothing-new   (changes = the quick answer was wrong or misleadingly incomplete)',
          'DELTA: one line a host can say aloud (empty for confirms / nothing-new)',
          'Then at most 150 words of evidence, then a line "Sources: <urls>".',
          b.extra_prompt || '',
        ].filter(Boolean).join('\n'),
        onStart: () => update(r.id, (x) => (x.deep?.status === 'queued' ? { ...x, deep: { ...x.deep, status: 'running' } } : x)).catch(() => {}),
        onDone: (j, ok) => landed(r.id, j, ok).catch((e) => bus.emit('system', 'ERROR', `research ${r.id}: ${e.message}`)),
      });
    } catch (e) {
      return update(r.id, (x) => ({ ...x, deep: { status: 'failed', error: `could not start the check: ${e.message}`, verdict: null, delta: '', sources: [], at: iso() } }));
    }
    return update(r.id, (x) => ({ ...x, deep: { status: 'queued', job, verdict: null, delta: '', sources: [], at: iso() } }));
  }

  async function landed(id, job, ok) {
    const r = records.get(id); if (!r) return;
    const p = parseVerdict(job.result);
    const deep = { ...r.deep, status: ok && p.verdict ? 'done' : 'failed', verdict: ok ? p.verdict : null, delta: p.delta, sources: p.sources, answer: ok ? p.answer : job.result, at: iso() };
    bus.emit(ctx.directorId || 'system', 'RESEARCH', `${id} ${deep.status === 'done' ? deep.verdict : 'unverified'}: ${r.question}${p.delta ? ` -> ${p.delta}` : ''}`, { data: { research: id, deep } });
    if (deep.verdict === 'adds' || deep.verdict === 'changes') {
      const text = deep.verdict === 'adds'
        ? `[RESEARCH ${id} adds] On "${r.question}": ${p.delta || p.answer.slice(0, 300)}\n(Offer it at the next natural pause in one line, e.g. "I've got more on that when you want it." Never interrupt for it.)`
        : `[RESEARCH ${id} changes] On "${r.question}" we said: ${r.quick.answer}\nVerified: ${p.delta || p.answer.slice(0, 300)}\n(Surface this smoothly at the next pause: the one-line correction, then hand back.)`;
      deep.delivered = !!ctx.inject(ctx.sysItem(text), deep.verdict === 'changes' ? 'when_idle' : 'no');
    }
    await update(id, (x) => ({ ...x, deep }));
  }

  const list = () => [...records.values()].map((r) => ({ id: r.id, question: r.question, verdict: status(r), at: r.quick?.at, said_in_room: r.said_in_room }));
  const show = (id) => { const r = records.get(id); if (!r) throw err(404, `no research record ${id}`); return r; };
  return { quick, list, show };
}
