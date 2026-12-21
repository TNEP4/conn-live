// A recorded outside web page for frames that show a web tab (https://example.com/...): the harness gives it to the
// tab's iframe, so such a frame renders the same offline, every time (AGENTS.md: frames import fixtures, never the network).
export const WEB_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Example Notes: pricing</title>
<style>
  body { margin: 0; font: 16px/1.55 -apple-system, system-ui, sans-serif; color: #1d1d1f; background: #fff; }
  header { display: flex; align-items: center; gap: 24px; padding: 18px 48px; border-bottom: 1px solid #e5e5ea; }
  header b { font-size: 18px; } header nav { display: flex; gap: 20px; color: #6e6e73; font-size: 14px; }
  main { max-width: 980px; margin: 0 auto; padding: 48px; }
  h1 { font-size: 40px; line-height: 1.1; margin: 0 0 12px; letter-spacing: -0.02em; }
  p.lead { color: #6e6e73; font-size: 19px; margin: 0 0 36px; }
  .plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
  .plan { border: 1px solid #e5e5ea; border-radius: 14px; padding: 22px; }
  .plan.pick { border-color: #1d1d1f; }
  .plan h2 { font-size: 17px; margin: 0 0 6px; } .plan .price { font-size: 28px; font-weight: 700; }
  .plan ul { padding-left: 18px; color: #424245; font-size: 14px; }
  table { width: 100%; border-collapse: collapse; margin-top: 40px; font-size: 14px; }
  td, th { text-align: left; padding: 10px 8px; border-bottom: 1px solid #e5e5ea; }
</style></head><body>
<header><b>Example Notes</b><nav><span>Product</span><span>Pricing</span><span>Docs</span><span>Sign in</span></nav></header>
<main>
  <h1>Simple pricing</h1>
  <p class="lead">Start free. Pay when your notes start paying you back.</p>
  <div class="plans">
    <div class="plan"><h2>Free</h2><div class="price">$0</div><ul><li>One person</li><li>1,000 notes</li></ul></div>
    <div class="plan pick"><h2>Pro</h2><div class="price">$12</div><ul><li>Unlimited notes</li><li>Search in every file</li></ul></div>
    <div class="plan"><h2>Team</h2><div class="price">$30</div><ul><li>Up to ten people</li><li>Shared folders</li></ul></div>
  </div>
  <table><tr><th>Included</th><th>Free</th><th>Pro</th><th>Team</th></tr>
    <tr><td>Notes</td><td>1,000</td><td>Unlimited</td><td>Unlimited</td></tr>
    <tr><td>Search</td><td>Titles</td><td>Every file</td><td>Every file</td></tr>
    <tr><td>Support</td><td>Help pages</td><td>Email</td><td>Priority</td></tr></table>
</main></body></html>`;
