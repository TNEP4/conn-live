// B338 (S24 test, 21 Dec 15:45 to 15:52): Codex walked the human through its own page (meet-conn.html) with steps that
// showed the whole page, or no page at all, while it talked about one part of it ("Can you please focus on the right
// section you're talking about?", "Codex, you forgot to focus on the right section."); its second tour backed out
// between topics with silent steps that flashed past. What the human wanted was Claude's zoom on the one part ("a proper
// zoom ... a clear view"). The skill says how (skill/agent/SKILL.md, "Walking through a page"); this is the cheap check
// a live session gets back from walkthrough.start and walkthrough.insert: advice, never a refusal.
import { isPage } from './pages.mjs';
import { slideRef } from './deck.mjs';

/** A page taller than the stage, by its shape: two or more sections. A deck (its slides are sections numbered
 *  id="1", id="2", deck.mjs) walks by slide ("deck.html#2"), so it is not one. */
export function longPage(page) {
  if (/<section\b[^>]*\bid=["']?1\b/i.test(page?.html || '')) return null;
  const sections = (page?.parts || []).filter((p) => p.kind === 'section' && !p.name.includes('/'));
  return sections.length >= 2 ? sections.map((p) => p.name) : null;
}

/** The steps of a plan that talk over a whole long page or flash past, as warnings for the result. A step without a show
 *  stays on what the step before showed; before the plan's first show (an insert's answer on the page already there)
 *  it is not judged. */
// S25 review P3 (tour-focus.mjs:38): a silent step at pace wait waits for his next, so it never flashes past: a step is
// judged at the pace it plays (pace: the tour's, 'auto' or 'wait'; an answer inserted at now plays through whatever it is: the caller says auto)
export async function tourFocusWarnings(ctx, plan, { pace = 'auto' } = {}) {
  if (!ctx?.pages?.read || !Array.isArray(plan)) return [];
  const pages = new Map();
  const sectionsOf = async (name) => {
    if (!pages.has(name)) pages.set(name, await ctx.pages.read(name).then(longPage, () => null));
    return pages.get(name);
  };
  const whole = new Map(); // page -> the step numbers that talk over the whole of it
  const flashes = [];
  let shown = null; // the string the step before showed (carried forward to a step without a show)
  for (const [i, s] of plan.entries()) {
    const show = typeof s.show === 'string' ? s.show.trim() : s.show ? null : shown;
    if (s.show !== undefined) shown = typeof s.show === 'string' ? s.show.trim() : null;
    if (!show || s.drive || slideRef(show)) continue;
    const [name, part] = show.split('#');
    if (!isPage(name) || !(await sectionsOf(name))) continue;
    if (s.say && !part) whole.set(name, [...(whole.get(name) || []), i + 1]);
    if (!s.say && part && i < plan.length - 1 && pace !== 'wait') flashes.push(i + 1);
  }
  const out = [];
  for (const [name, steps] of whole) {
    const parts = pages.get(name);
    out.push(`${steps.length > 1 ? `steps ${steps.join(', ')} talk` : `step ${steps[0]} talks`} over the whole of ${name}, a page taller than the stage: show the exact part each line is about, zoomed, before it speaks ("${name}#${parts[0]} zoom"; artifact.parts lists the names: ${parts.slice(0, 8).join(', ')}, and their own parts)`);
  }
  if (flashes.length) out.push(`${flashes.length > 1 ? `steps ${flashes.join(', ')} show` : `step ${flashes[0]} shows`} a part with nothing said, so it flashes past: to back out between topics, show the section unzoomed on a step with one line about it`);
  return out;
}
