// Records one page (B99) and the room's own page frame from the real server, for the design board: there is no server
// behind a frame. Run it after server/page/ or server/page-parts.mjs changes: node app/design/fixtures/page.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = path.join(HERE, '../../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-page-'));
process.env.CONN_LIVE_FAKE_PROVIDERS = '1'; process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
const { startServer } = await import(path.join(ROOT, 'server/index.mjs')); const { doAction } = await import(path.join(ROOT, 'server/actions.mjs'));
const DIR = path.join(TMP, 'room'); fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Page' }));
const S = await startServer({ dir: DIR, port: 4690, quiet: true });
// the pricing example, as the model wrote it, without the picture it points to
const html = fs.readFileSync(path.join(ROOT, 'docs/specs/b99-examples/studio-beats-team-from-17.html'), 'utf8').replace(/<section id="today">[\s\S]*?<\/section>\s*/, '').replace(/These are your made-up prices, not tested with any buyer\./, 'Example prices, not tested with any buyer.').replace(/Your made-up prices/, 'Example prices');
await S.ctx.artifacts.write('pricing-page.html', html, 'director');
const page = await doAction(S.ctx, 'artifact.page', { name: 'pricing-page.html' }, { channel: 'app', by: 'human' });
fs.writeFileSync(path.join(HERE, 'page.json'), `${JSON.stringify({ about: 'Written by fixtures/page.mjs. Do not edit by hand.', page, frame: S.ctx.pages.frame().body }, null, 1)}\n`);
await S.close(); fs.rmSync(TMP, { recursive: true, force: true }); console.log('page.json written');
process.exit(0);
