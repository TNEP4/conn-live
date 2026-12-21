import { VoiceAvatar } from "@/components/voice-art";
import { geminiTags, tagsOf, voiceAvatar, type GeminiVoice, type VoiceTags } from "@/lib/voice-catalog";
import library from "@/lib/gemini-voices.json";

export const meta = { title: "B233: a small avatar for every voice, from its tags", viewport: "laptop", description: "Each voice gets a gradient circle made in code from its catalog tags: warmth sets the hue (cool blue, violet, warm coral), energy its strength and light, the accent turns the second colour, the register the shape (a narrator glows from below, a conversation runs on the diagonal, a technical voice blends top to bottom, a playful one is two soft lights, an authoritative one is lit from above). A Gemini library voice reads them from its own persona and description, and its pitch lifts or deepens the light. The same voice always looks the same." };

// two voices of the agents' catalog (server/voices.json tags) and two of the Gemini library (its own persona, gender,
// pitch and description: Conn's default Zephyr, and Achird, a Companion & Peer)
const lib = (id: string) => geminiTags((library as { voices: GeminiVoice[] }).voices.find((v) => v.id === id)!);
const SHOWN: { id: string; name: string; tags: VoiceTags }[] = [
  { id: "en-us-elio", name: "Elio", tags: tagsOf("en-us-elio")! },
  { id: "en-gb-storyteller-2", name: "Storyteller 2 (UK)", tags: tagsOf("en-gb-storyteller-2")! },
  { id: "zephyr", name: "Zephyr (Conn)", tags: lib("zephyr") },
  { id: "achird", name: "Achird", tags: lib("achird") },
];

export default function Frame() {
  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-12 overflow-auto bg-background px-6 py-10 text-foreground">
      <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 xl:grid-cols-4 xl:gap-14">
        {SHOWN.map((v) => {
          const t = v.tags;
          return (
            <div key={v.id} className="flex w-[220px] flex-col items-center gap-4 text-center">
              <VoiceAvatar voice={v.id} tags={t} size={96} />
              <div className="text-[17px] font-medium">{v.name}</div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-left text-[13px]">
                <dt className="text-muted-foreground">warmth</dt><dd>{t.warmth}</dd>
                <dt className="text-muted-foreground">energy</dt><dd>{t.energy}</dd>
                <dt className="text-muted-foreground">register</dt><dd>{t.register?.join(", ")} ({voiceAvatar(v.id, t).shape})</dd>
                <dt className="text-muted-foreground">accent</dt><dd>{t.accent}</dd>
                {t.persona && (<><dt className="text-muted-foreground">persona</dt><dd>{t.persona}</dd></>)}
                {t.pitch && (<><dt className="text-muted-foreground">voice</dt><dd>{t.gender}, {t.pitch} pitch</dd></>)}
              </dl>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-xl border px-5 py-3 text-[13px]">
        <span className="text-muted-foreground">In a picker, 16 px:</span>
        {SHOWN.map((v) => (
          <span key={v.id} className="inline-flex items-center gap-2"><VoiceAvatar voice={v.id} tags={v.tags} />{v.name}</span>
        ))}
      </div>
    </div>
  );
}
