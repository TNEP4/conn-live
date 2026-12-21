#!/usr/bin/env node
// A fake claude / codex for tests: speaks each runtime's JSONL dialect. Behaviour is chosen by words in the prompt.
const argv = process.argv.slice(2);
// sign-in probes (v1.5 join preflight): FAKE_SIGNED_OUT=1 says logged out
if (argv[0] === '--version') { console.log('9.9.9-fake'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'status') { console.log(JSON.stringify({ loggedIn: !process.env.FAKE_SIGNED_OUT })); process.exit(0); }
if (argv[0] === 'login' && argv[1] === 'status') { console.log(process.env.FAKE_SIGNED_OUT ? 'Not logged in' : 'Logged in'); process.exit(process.env.FAKE_SIGNED_OUT ? 1 : 0); }
const codex = argv[0] === 'exec';
const prompt = codex ? argv[argv.length - 1] : argv[argv.indexOf('-p') + 1];
if (process.env.FAKE_ARGS_FILE) {
  const fs = await import('node:fs'); const m = argv.indexOf('--mcp-config');
  fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ argv, env: Object.keys(process.env), mcp: m >= 0 ? fs.readFileSync(argv[m + 1], 'utf8') : null }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o, nl = true) => process.stdout.write(JSON.stringify(o) + (nl ? '\n' : ''));
if (codex) {
  // B280: a staged write. STAGE <rel> <word>: writes "# <word>" at <rel> under the first staging folder the prompt names
  // and reports it (file_change); SHELLSTAGE <rel> <word>: the same through a shell, no event (the end-of-job sweep);
  // LINKSTAGE <abs>: the staging folder replaced by a symlink to <abs> (the room must never read through it);
  // INPLACE <abs>: an in-place edit of a granted folder that the sandbox refused (a failed file_change)
  const stage = (prompt.match(/^- \S+ -> stage in (\S+)$/m) || [])[1];
  const fsm = await import('node:fs'); const pathm = await import('node:path');
  for (const [, abs] of prompt.matchAll(/\bLINKSTAGE (\S+)/g)) if (stage) { fsm.rmSync(stage, { recursive: true, force: true }); fsm.symlinkSync(abs, stage); }
  for (const [, how, rel, word] of prompt.matchAll(/\b(STAGE|SHELLSTAGE) (\S+) (\S+)/g)) {
    if (!stage) break;
    const f = pathm.join(stage, rel); fsm.mkdirSync(pathm.dirname(f), { recursive: true }); fsm.writeFileSync(f, `# ${word}\n`);
    if (how === 'STAGE') out({ type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path: f, kind: 'add' }] } });
  }
}
if (/SLEEP/.test(prompt)) { process.on('SIGTERM', () => { if (!/STUBBORN/.test(prompt)) process.exit(143); }); await sleep(60000); }
const hold = Number((prompt.match(/HOLD(\d+)/) || [])[1] || 0);
if (hold) await sleep(hold);
let result = `fake result: ${prompt.split('\n').find((l) => l.startsWith('Question') || l.startsWith('Request')) || prompt.slice(0, 60)}`;
if (/Verify research|verifying a quick web answer/.test(prompt)) result = /CHANGEME/.test(prompt) ? 'VERDICT: changes\nDELTA: it is actually 42\nEvidence. Sources: https://example.org/a' : 'VERDICT: confirms\nDELTA:\nAll good. Sources: https://example.org/b';
// FAKEROOM:{...} in the prompt (to the end of its line): the answer ends with that room block (B9)
const roomBlock = (prompt.match(/FAKEROOM:(\{.*\})/) || [])[1];
if (roomBlock) result = `fake answer: the list is on the stage.\n\n\`\`\`room\n${roomBlock}\n\`\`\``;
// FAKEDECK in the request: the slides an agent hands back (B87)
if (/FAKEDECK/.test(prompt)) result = 'Here are your slides.\n\n---DECK---\n# How this room works\n## Who is here\n- **Nic** decides\n- **Neon** looks things up\nSay: Two of us, and one decides.\n## How a request travels\n<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>\nSay: You speak once, the room routes it.\n';
const fail = /FAILJOB/.test(prompt);
// B40: LIMITJOB fails with Claude Code's usage-limit words unless the job runs on a model named fallback-*
const modelArg = argv.includes('--model') ? argv[argv.indexOf('--model') + 1] : '';
if (/LIMITJOB/.test(prompt) && !/^fallback-/.test(modelArg)) {
  out({ type: 'result', subtype: 'error', is_error: true, result: "You've hit your limit · resets Dec 13 (America/New_York)" }, false);
  process.exit(1);
}
if (/LIMITJOB/.test(prompt)) result = `answered on ${modelArg}`;
if (codex) {
  out({ type: 'thread.started' });
  for (const [, abs] of prompt.matchAll(/\bINPLACE (\S+)/g)) {
    out({ type: 'item.started', item: { type: 'file_change', status: 'in_progress', changes: [{ path: abs, kind: 'update' }] } });
    out({ type: 'item.completed', item: { type: 'file_change', status: 'failed', changes: [{ path: abs, kind: 'update' }] } });
  }
  out({ type: 'item.started', item: { type: 'command_execution', command: 'rg foo' } });
  out({ type: 'item.completed', item: { type: 'agent_message', text: result } });
  out(fail ? { type: 'turn.failed', error: { message: 'boom' } } : { type: 'turn.completed', usage: {} }, false);
} else {
  // FAKEPAGE (B99): an answer with a page in it, typed in pieces when partial messages were asked for
  if (/FAKEPAGE/.test(prompt)) {
    result = 'Here is the page.\n---PAGE---\n<header><h1>Trials work</h1><p>Keep them.</p></header>\n<section id="why"><h2>Why</h2><p>They convert.</p></section>\n';
    if (argv.includes('--include-partial-messages')) for (let i = 0; i < result.length; i += 24) { out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: result.slice(i, i + 24) } } }); await sleep(25); }
    if (/FAKEPAGETHEN/.test(prompt)) { // it looked something up after the page and closed with another message: only that one is the result
      out({ type: 'stream_event', event: { type: 'message_stop' } }); result = 'All checked.';
      if (argv.includes('--include-partial-messages')) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: result } } });
    }
    out({ type: 'result', subtype: 'success', is_error: false, result }); process.exit(0);
  }
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/tmp/x' } }] } });
  // a multibyte character split across two writes, and a final record with no newline
  const line = Buffer.from(JSON.stringify({ type: 'result', subtype: fail ? 'error' : 'success', is_error: fail, result: `${result}${roomBlock ? '' : ' café'}` })); // a room block must stay the answer's end
  const cut = line.indexOf(Buffer.from('é')) + 1;
  process.stdout.write(line.subarray(0, cut)); await sleep(20); process.stdout.write(line.subarray(cut));
}
