// Usage numbers for the telemetry Usage view and footer. Realtime tokens come from the response.done
// events this page received (or, after a reload, RT events whose data carries usage); director jobs
// from JOB= / JOB! events whose data carries `usage` / `total_cost_usd` (claude -p stream-json result).
import { p50 } from "./voice";
import { replyUsd } from "./voice/gemini";
import type { State } from "./store";
import type { FermiEvent } from "./types";

// Voice replies are priced one by one, by the model that made each (voice/gemini.ts replyUsd).
// the voice session's input transcription when no STT event carries its priced cost (older servers): gpt-transcribe
const TRANSCRIBE_PER_MIN = 0.0045;

export const durMs = (d?: string) => {
  if (!d) return undefined;
  const m = /^([\d.]+)\s*(ms|s|m)\b/.exec(d.trim());
  if (!m) return undefined;
  const v = parseFloat(m[1]);
  return m[2] === "ms" ? v : m[2] === "s" ? v * 1000 : v * 60000;
};

export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
export const fmtUsd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`;
export const fmtMs = (ms: number) => (ms >= 10000 ? `${Math.round(ms / 1000)}s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);

type AnyUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; input_token_details?: any; output_token_details?: any };

export function computeUsage(s: State, events: FermiEvent[]) {
  // realtime
  let rt = s.rtUsage;
  let usd = rt.usd ?? 0; // priced reply by reply, each by its own model (index.ts)
  if (!rt.responses) {
    usd = 0;
    rt = { ...rt };
    for (const e of events) {
      if (e.tag !== "RT") continue;
      const d = e.data as any;
      const u: AnyUsage | undefined = d?.usage ?? d?.response?.usage;
      if (!u) continue;
      // after a reload: the server's own price for that reply, else its recorded model's rates
      usd += typeof d?.cost_usd === "number" ? d.cost_usd : replyUsd(u, typeof d?.model === "string" ? d.model : undefined);
      rt.input += u.input_tokens || 0;
      rt.output += u.output_tokens || 0;
      rt.cachedIn += u.input_token_details?.cached_tokens || 0;
      rt.audioIn += u.input_token_details?.audio_tokens || 0;
      rt.textIn += u.input_token_details?.text_tokens || 0;
      rt.audioOut += u.output_token_details?.audio_tokens || 0;
      rt.textOut += u.output_token_details?.text_tokens || 0;
      rt.lastInput = u.input_tokens || rt.lastInput;
      rt.responses++;
    }
  }
  const voiceUsd = usd;

  // director jobs
  let bIn = 0;
  let bOut = 0;
  let brainUsd = 0;
  let started = 0;
  let done = 0;
  let failed = 0;
  const jobDurs: number[] = [];
  for (const e of events) {
    if (e.tag === "JOB+") started++;
    else if (e.tag === "JOB=" || e.tag === "JOB!") {
      if (e.tag === "JOB=") done++;
      else failed++;
      const ms = durMs(e.dur);
      if (ms !== undefined) jobDurs.push(ms);
      const d = e.data as any;
      const u: AnyUsage | undefined = d?.usage ?? d?.result?.usage;
      if (u) {
        bIn += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        bOut += u.output_tokens || 0;
      }
      const c = d?.total_cost_usd ?? d?.cost_usd ?? d?.result?.total_cost_usd;
      if (typeof c === "number") brainUsd += c;
    }
  }
  const running = Math.max(s.presence.jobs || 0, started - done - failed, 0);
  // transcription: the server prices each STT's usage (cost_usd); the live captions session reports its own usage,
  // and its newest RT event carries the running totals (contract v1.2 gaps, 2)
  let sttUsd = 0;
  let sttSec = 0;
  let priced = false;
  let captions = { seconds: 0, usd: 0 };
  const thin = { shadow: { turns: 0, usd: 0 }, live: { turns: 0, usd: 0 } };
  for (const e of events) {
    const d = e.data as any;
    if (e.tag === "STT" && typeof d?.cost_usd === "number") {
      priced = true;
      sttUsd += d.cost_usd;
      sttSec += d.usage?.type === "duration" ? Number(d.usage.seconds) || 0 : 0;
    } else if (e.tag === "RT" && d?.captions && d.totals) captions = { seconds: Number(d.totals.captions_seconds) || 0, usd: Number(d.totals.captions_usd) || 0 };
    else if (e.tag === "THIN" && typeof d?.cost_usd === "number") {
      // v1.8: the thin host's decisions, in shadow beside the voice or live as the host
      const k = d.mode === "live" ? "live" : "shadow";
      thin[k].turns += 1;
      thin[k].usd += d.cost_usd;
    }
  }
  const minutes = priced && sttSec ? sttSec / 60 : s.speechMs / 60000;
  const transcribeUsd = priced ? sttUsd : minutes * TRANSCRIBE_PER_MIN;
  const median = jobDurs.length ? jobDurs.slice().sort((a, b) => a - b)[Math.floor(jobDurs.length / 2)] : undefined;

  return {
    rtt: p50(s.rtt),
    captionLag: p50(s.captionLag),
    jobs: { running, done, failed, median },
    rt,
    voiceUsd,
    transcribe: { minutes, usd: transcribeUsd },
    captions: { minutes: captions.seconds / 60, usd: captions.usd },
    brain: { input: bIn, output: bOut, usd: brainUsd },
    thin,
    tokens: rt.input + rt.output + bIn + bOut,
    total: voiceUsd + transcribeUsd + captions.usd + brainUsd + thin.shadow.usd + thin.live.usd,
    // S23 B313: no "paid" here. What you pay is one number, the ledger's (lib/ledger.ts paidOf); this sum missed the
    // agenda keeper, the agents' voices and image reads, and said $0.44 under a $0.35 headline
    context: rt.lastInput,
  };
}
export type Usage = ReturnType<typeof computeUsage>;
