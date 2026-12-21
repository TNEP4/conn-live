// The S18 board scene's board (B256): a 4-section naming timeline from Test 6, laid out by the room's own sections
// helper (server/board.mjs) with the room's orb colours (server/orb-colors.mjs). Run from the repo root:
//   node app/design/fixtures/s18-board.mjs   -> app/design/fixtures/s18-board.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addSection, checkBoard, boardStamp } from '../../../server/board.mjs';
import { castOf } from '../../../server/orb-colors.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cast = castOf({ participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code', avatar: 'logo:claude', color: '#D97757' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', avatar: 'logo:codex', color: '#5B63F2' },
  { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', model: 'gemini-4-neon-high', avatar: 'logo:gemini', color: '#1F9D55' }] });
const SECTIONS = [
  { title: 'What the name must say', time: '15:48', by: 'Claude', body: 'Short and sayable, easy to spell by ear. Works as a CLI command. Could double as the host\'s name. Open source, developer first.' },
  { title: 'Candidates', time: '16:05', by: 'Claude', items: [
    { title: 'Stagedoor', note: 'the door the crew walks through to the show', chips: ['stagedoor.dev:free', 'getstagedoor.com:free'], score: 3.4 },
    { title: 'Flyloft', note: 'where the crew works above the stage', chips: ['flyloft.dev:free', 'getflyloft.com'], score: 3.0 },
    { title: 'Bandstand', note: 'one lead, an ensemble of voices', chips: ['getbandstand.com:free', { label: 'band.ai', state: 'risk' }], score: 3.8 },
    { title: 'Parley', note: 'already a multi-agent chat room', chips: ['parley.dev:taken'], score: 1.5, tone: 'folded' }] },
  { title: 'Blind vote', time: '16:08', by: 'Codex and Neon', items: [
    { title: 'Bandstand', votes: ['codex', 'neon', 'director'], score: 17, max: 20, tone: 'decided' },
    { title: 'Stagedoor', votes: ['codex', 'neon'], score: 13, max: 20 },
    { title: 'Slot', votes: ['neon'], score: 9, max: 20 }] },
  { title: 'Nic\'s picks', time: '16:15', by: 'Nic', kind: 'list', items: [
    { title: 'Bandstand', note: 'the room as a band: one lead, many voices', tone: 'decided', votes: ['human'], chips: ['getbandstand.com:free'] },
    { title: 'Stagedoor', note: 'the runner-up; the .dev is free', tone: 'open', votes: ['human'], chips: ['stagedoor.dev:free'] }] },
];
let board = { type: 'excalidraw', version: 2, source: 'conn-live', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} };
const sections = [];
for (const s of SECTIONS) { const r = addSection(board, s, { cast, now: Date.parse('2026-12-17T15:15:00Z') }); board = r.board; sections.push(r.section); }
const warnings = checkBoard(board.elements);
if (warnings.length) throw new Error(`render check: ${warnings.map((w) => w.text).join('; ')}`);
// as the room stores it: stamped (the versions an open editor never beats)
const content = String(boardStamp(JSON.stringify(board), JSON.stringify({ elements: [] }), { now: 1 }));
fs.writeFileSync(path.join(here, 's18-board.json'), `${JSON.stringify({ content, sections, cast }, null, 1)}\n`);
console.log(`s18-board.json: ${sections.length} sections, ${board.elements.length} elements`);
