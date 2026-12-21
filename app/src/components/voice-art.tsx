// B233 (Test 5, 14:04:48): who makes a model, as its maker's real mark beside its name in every model picker, and a
// small gradient circle for every voice, made from its catalog tags (lib/voice-catalog.ts voiceAvatar).
import claudeLogo from "@/assets/claude.svg";
import elevenLogo from "@/assets/elevenlabs.svg";
import geminiLogo from "@/assets/gemini-color.svg";
import openaiLogo from "@/assets/openai.svg";
import { CaretDownIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { geminiTags, groupVoices, languageName, loadGeminiVoices, personaFamily, voiceAvatar, type GeminiVoice, type Provider, type VoiceTags } from "@/lib/voice-catalog";

const NAME: Record<Provider, string> = { openai: "OpenAI", google: "Google Gemini", elevenlabs: "ElevenLabs", anthropic: "Anthropic" };
/** one-colour marks take the text colour (they read on both themes); Gemini's and Claude's keep their own colours */
const MONO: Partial<Record<Provider, string>> = { openai: openaiLogo, elevenlabs: elevenLogo };
const COLOR: Partial<Record<Provider, { src: string; tint?: string }>> = { google: { src: geminiLogo }, anthropic: { src: claudeLogo, tint: "#D97757" } };

export function ProviderLogo({ provider, size = 14, className }: { provider: Provider; size?: number; className?: string }) {
  const mono = MONO[provider];
  const s = { width: size, height: size };
  if (mono) {
    const m = `url("${mono}") center/contain no-repeat`;
    return <span role="img" aria-label={NAME[provider]} title={NAME[provider]} data-provider={provider} className={cn("inline-block shrink-0 bg-current", className)} style={{ ...s, mask: m, WebkitMask: m }} />;
  }
  const c = COLOR[provider]!;
  if (c.tint) {
    const m = `url("${c.src}") center/contain no-repeat`;
    return <span role="img" aria-label={NAME[provider]} title={NAME[provider]} data-provider={provider} className={cn("inline-block shrink-0", className)} style={{ ...s, backgroundColor: c.tint, mask: m, WebkitMask: m }} />;
  }
  return <img src={c.src} alt={NAME[provider]} title={NAME[provider]} data-provider={provider} draggable={false} className={cn("inline-block shrink-0", className)} style={s} />;
}

/** A voice's avatar: a small glass circle, the same for the same voice everywhere */
export function VoiceAvatar({ voice, size = 16, className, tags }: { voice: string; size?: number; className?: string; /** its own fields when the caller has them (the Gemini library) */ tags?: VoiceTags }) {
  const a = voiceAvatar(voice, tags);
  return <span aria-hidden data-voice-avatar={voice} data-shape={a.shape} className={cn("inline-block shrink-0 rounded-full shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.18)]", className)} style={{ width: size, height: size, background: a.background }} />;
}

/** B232 (S17): Conn's voice on gemini-live-1, from the whole Gemini library (770 English voices cached by
 *  scripts/gemini-voices.mjs): a search field, then the voices grouped by language and persona, each with its avatar,
 *  its persona and its description. A voice the list does not have (typed into the config) still shows as itself. */
export function GeminiVoicePick({ value, onChange, defaultOpen }: { value: string; onChange: (v: string) => void; /** for the design canvas */ defaultOpen?: boolean }) {
  const [list, setList] = useState<GeminiVoice[] | null>(null);
  const [open, setOpen] = useState(!!defaultOpen);
  const [query, setQuery] = useState("");
  useEffect(() => void loadGeminiVoices().then(setList).catch(() => setList([])), []);
  const current = list?.find((v) => v.id.toLowerCase() === value.toLowerCase());
  const tags = current ? geminiTags(current) : undefined;
  const groups = useMemo(() => (list ? groupVoices(list, query) : []), [list, query]);
  const shown = groups.reduce((n, g) => n + g.voices.length, 0);
  let budget = 240; // a long list renders in pieces: a search finds the rest
  return (
    <Popover open={open} onOpenChange={(o) => (setOpen(o), o || setQuery(""))}>
      <PopoverTrigger aria-label="Voice" className="flex h-8 min-w-[168px] max-w-[240px] items-center justify-between gap-2 rounded-lg border bg-background px-2.5 text-[12.5px] hover:bg-muted">
        <span className="flex min-w-0 items-center gap-2">
          <VoiceAvatar voice={value} tags={tags} />
          <span className="truncate">{current ? `${current.name}: ${personaFamily(current.persona)}` : value}</span>
        </span>
        <CaretDownIcon size={12} className="shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="z-50 flex max-h-[420px] w-[380px] flex-col overflow-hidden rounded-xl border bg-popover text-[13px] text-popover-foreground shadow-xl outline-none">
        <label className="flex items-center gap-2 border-b px-3 py-2">
          <MagnifyingGlassIcon size={14} className="shrink-0 text-muted-foreground" />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={list ? `Search ${list.length} Gemini voices: warm, British, narrator...` : "Loading the voices..."} aria-label="Search voices" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground" />
        </label>
        {/* S23 B311: no padding above the list: a sticky header sticks at the scroller's padding edge, so a top padding
            left a band where the row under it showed half-cut (Despina) between the search and the header */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-1" role="listbox" aria-label="Gemini voices">
          {groups.map((g) => {
            if (budget <= 0) return null;
            const voices = g.voices.slice(0, budget);
            budget -= voices.length;
            return (
              <div key={`${g.language}|${g.persona}`} role="group" aria-label={`${languageName(g.language)}, ${g.persona}`}>
                <div className="sticky top-0 z-10 bg-popover px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  {languageName(g.language)} <span className="text-muted-foreground/60">·</span> {g.persona}
                </div>
                {voices.map((v) => (
                  <button key={v.id} type="button" role="option" aria-selected={v.id.toLowerCase() === value.toLowerCase()} onClick={() => (onChange(v.id), setOpen(false), setQuery(""))} className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted aria-selected:bg-muted">
                    <VoiceAvatar voice={v.id} tags={geminiTags(v)} size={20} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <span className="font-medium">{v.name}</span>
                        <span className="truncate text-[11.5px] text-muted-foreground">{[v.gender, v.pitch && `${v.pitch} pitch`, v.accent].filter(Boolean).join(", ")}</span>
                      </span>
                      <span className="line-clamp-1 text-[11.5px] text-muted-foreground">{v.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
          {list && !shown && <div className="px-2 py-3 text-[12px] text-muted-foreground">No voice matches "{query}".</div>}
          {shown > 240 && <div className="px-2 py-2 text-[11.5px] text-muted-foreground">240 of {shown} shown: search to find the others.</div>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
