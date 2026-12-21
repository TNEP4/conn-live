// The pairing page a phone sees on the tailnet before it is paired (contract v1.3). Self-contained (no app bundle, no
// token): with a secret in the URL fragment (the QR link) it pairs at once; otherwise it asks for the 8-letter code.
const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);

export function pairPage({ nonce, title = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Join the room - Conn Live</title>
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
  :root { --bg: #fafaf9; --fg: #1c1917; --muted: #78716c; --line: #e7e5e4; --accent: #3b5bdb; --bad: #c2410c; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --fg: #fafaf9; --muted: #a8a29e; --line: #292524; --accent: #7b93f0; --bad: #fb923c; } }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-text-size-adjust: 100%; }
  main { max-width: 26rem; margin: 0 auto; padding: max(3rem, env(safe-area-inset-top)) 1.5rem max(2rem, env(safe-area-inset-bottom)); }
  .orb { width: 56px; height: 56px; border-radius: 50%; background: radial-gradient(circle at 35% 30%, #fff, var(--accent) 60%); margin-bottom: 1.5rem; }
  h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 .5rem; letter-spacing: -.01em; }
  p { margin: 0 0 1rem; color: var(--muted); }
  label { display: block; font-weight: 600; margin: 1.5rem 0 .5rem; }
  input { width: 100%; height: 56px; border: 1px solid var(--line); border-radius: 14px; background: transparent; color: var(--fg); font: 600 1.5rem/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .18em; text-align: center; text-transform: uppercase; padding: 0 1rem; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { width: 100%; height: 56px; margin-top: 1rem; border: 0; border-radius: 14px; background: var(--fg); color: var(--bg); font: 600 1.05rem/1 inherit; font-family: inherit; }
  button:disabled { opacity: .5; }
  #msg { min-height: 1.5em; margin-top: 1rem; font-size: .95rem; }
  #msg.bad { color: var(--bad); }
  ol { padding-left: 1.2rem; color: var(--muted); margin: 0 0 1rem; }
  li { margin: .25rem 0; }
</style>
</head>
<body>
<main>
  <div class="orb" aria-hidden="true"></div>
  <h1>Join ${esc(title) || 'the room'}</h1>
  <p id="lead">This phone is not paired with the room yet.</p>
  <ol>
    <li>On the laptop, open the room and choose <b>Join from phone</b>.</li>
    <li>Scan the code with this phone's camera, or type the 8 letters under it here.</li>
  </ol>
  <form id="f" autocomplete="off">
    <label for="code">Code from the laptop</label>
    <input id="code" name="code" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="9" placeholder="ABCD-EFGH" aria-describedby="msg">
    <button id="go" type="submit">Pair this phone</button>
  </form>
  <div id="msg" role="status" aria-live="polite"></div>
</main>
<script nonce="${esc(nonce)}">
(function () {
  var msg = document.getElementById('msg'), go = document.getElementById('go'), input = document.getElementById('code');
  var say = function (t, bad) { msg.textContent = t; msg.className = bad ? 'bad' : ''; };
  var secret = '';
  var h = location.hash.slice(1);
  if (h) {
    var m = /(?:^|&)p=([A-Za-z0-9_-]{20,})/.exec(h);
    secret = m ? m[1] : (/^[A-Za-z0-9_-]{20,}$/.test(h) ? h : '');
    history.replaceState(null, '', location.pathname); // the secret never stays in history or a bookmark
  }
  function pair(body) {
    go.disabled = true; say('Pairing...');
    fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok) { say('Paired. Opening the room...'); location.replace('/'); return; }
        go.disabled = false; say((x.j && x.j.error) || 'Pairing failed. Make a new code on the laptop.', true);
      })
      .catch(function () { go.disabled = false; say('Could not reach the room. Is this phone on your tailnet?', true); });
  }
  document.getElementById('f').addEventListener('submit', function (e) {
    e.preventDefault();
    var c = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length !== 8) { say('The code has 8 letters and digits, like ABCD-EFGH.', true); return; }
    pair({ code: c });
  });
  if (secret) { document.getElementById('lead').textContent = 'Pairing this phone with the room.'; pair({ secret: secret }); }
})();
</script>
</body>
</html>`;
}
