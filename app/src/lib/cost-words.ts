// The cost panel's words (B91, 11 Dec test: "the blended list" and "the thin host" meant nothing to a reader): what each
// part does, for someone who never saw the code. The keys are the ledger's (server/usage.mjs). Pure, so a test can keep
// the two in step.

/** what is paid for: [its name, one line that says what it does]; `host` is the name of the room's voice */
export const SERVICE: Record<string, (host: string) => [name: string, does: string]> = {
  voice: (host) => [`${host}'s voice`, "Hears you and answers, live."],
  transcription: () => ["Your words, written down", "Turns what you say into text for the record."],
  captions: () => ["Live captions", "Shows your words on screen while you speak."],
  speech: () => ["The agents' voices", "Reads the agents' answers aloud."],
  thin: () => ["Background helper", "A small, cheap model that reads along and works out who should answer."],
  other: () => ["Small jobs", "Keeps the agenda up to date and reads the images you drop in."],
};
export const serviceWords = (key: string, host: string, label?: string) => SERVICE[key]?.(host) ?? ([label || key, ""] as [string, string]);

/** the same, by the part of the room that did the work (in the details) */
export const PART: Record<string, (host: string) => string> = {
  host: (host) => `${host}'s voice`, thin: () => "Background helper", keeper: () => "Keeping the agenda", captions: () => "Captions and your words, written down",
  tts: () => "The agents' voices", job: () => "Agents, working in the background", session: () => "Agents, in their own window", report: () => "Reported by an agent",
};
export const partWords = (key: string, host: string) => PART[key]?.(host) ?? key;

/** an amount as you would say it: never three zeros after the point */
export const money = (n: number) => (n <= 0 ? "$0.00" : n < 0.01 ? "under 1 cent" : `$${n.toFixed(2)}`);
export const minutes = (hours: number) => { const m = Math.round(hours * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };

/** The amount as the panel says it, in whole cents ("$0.52", "under 1 cent"): the Usage headline and the Telemetry footer both
 *  call this on the same number (lib/ledger.ts paidOf, S23 B313) */
export const amountWords = (usd: number) => money(Math.round(usd * 100) / 100 || usd);

/** Whole cents for each part that add up to the total's cents (largest remainder): the rows under "You pay" always sum
 *  to the amount above them (someone will add them up). */
export function cents(total: number, parts: number[]): number[] {
  const want = Math.round(total * 100);
  const raw = parts.map((p) => Math.max(0, p) * 100);
  const out = raw.map(Math.floor);
  let left = want - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k][1]] += 1;
  return out;
}
