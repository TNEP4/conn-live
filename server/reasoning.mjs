// B276 (17 Dec, Test 7, 18:13:24): the held-line re-check asked gpt-6-luna for reasoning effort "minimal", the model
// answered "openai 400: Unsupported value: 'minimal' is not supported with the 'gpt-6-luna' model", and a line held 63 s
// played as written. Every OpenAI call that sets a reasoning effort asks this module for one the model accepts: the
// nearest accepted effort to the one wanted (ties go to the faster one). A model the table does not know gets "low",
// which every reasoning model accepts, for anything below it. A 400 that names an effort as unsupported is remembered
// for the rest of the process (learnRefusal), so a model that changes its list costs one failed call, not every call.

/** The efforts each model accepts (an empty list: the model takes no reasoning field at all) */
export const MODEL_EFFORTS = Object.freeze({
  'gpt-6-luna': ['none', 'low', 'medium', 'high'],
  'gpt-6.1-terra': ['none', 'low', 'medium', 'high'],
  'gpt-5.6-luna': ['none', 'low', 'medium', 'high'],
  'gpt-5.4-nano': ['none', 'low', 'medium', 'high'],
  'gpt-5.4-mini': ['none', 'low', 'medium', 'high', 'xhigh'],
  'gpt-5-nano': ['minimal', 'low', 'medium', 'high'],
  'gpt-4.1-mini': [],
});
export const EFFORT_LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const refused = new Map(); // model -> Set of efforts it refused at run time

/** The efforts `model` accepts now (null: unknown model) */
export function effortsOf(model) {
  const list = MODEL_EFFORTS[model];
  const no = refused.get(model);
  if (!list) return no ? EFFORT_LADDER.filter((e) => !no.has(e) && e !== 'none' && e !== 'minimal') : null;
  return no ? list.filter((e) => !no.has(e)) : [...list];
}

/** The reasoning effort to send to `model` for `want` -> an effort, or null (send no reasoning field) */
export function effortFor(model, want = 'low') {
  const list = effortsOf(model);
  if (list === null) return EFFORT_LADDER.indexOf(want) < EFFORT_LADDER.indexOf('low') ? 'low' : want;
  if (!list.length) return null;
  if (list.includes(want)) return want;
  const at = EFFORT_LADDER.indexOf(want);
  const ranked = [...list].sort((a, b) => Math.abs(EFFORT_LADDER.indexOf(a) - at) - Math.abs(EFFORT_LADDER.indexOf(b) - at) || EFFORT_LADDER.indexOf(a) - EFFORT_LADDER.indexOf(b));
  return ranked[0];
}

/** The reasoning field for a request body: { reasoning: { effort } } or {} */
export const reasoningFor = (model, want) => { const e = effortFor(model, want); return e ? { reasoning: { effort: e } } : {}; };

/** An OpenAI error that refuses an effort ("Unsupported value: 'minimal' is not supported with the 'gpt-6-luna' model"):
 *  the effort is remembered as refused for that model. -> the refused effort, or null when the error is about something else */
export function learnRefusal(model, message) {
  const m = /unsupported value:\s*'([a-z]+)'/i.exec(String(message || ''));
  if (!m || !EFFORT_LADDER.includes(m[1].toLowerCase()) || !/reasoning|effort|not supported with/i.test(String(message))) return null;
  const e = m[1].toLowerCase();
  if (!refused.has(model)) refused.set(model, new Set());
  refused.get(model).add(e);
  return e;
}
/** Tests: forget what was learnt */
export const forgetRefusals = () => refused.clear();
