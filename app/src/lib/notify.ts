// A new chat message from anyone but the human, while the chat is not in view: a soft chime and a bubble under the
// speaker's orb (B152; a toast that opens the chat on a page without bubbles). Nothing for the human's own messages
// but their bubble, for job progress, or when the chat is already on screen.
import { audioCtx } from "./audio";
import { getIds, nameOf } from "./roster";
import { getState } from "./store";
import { answerArrived, chatShows, previewOf } from "./notify-logic";
import { currentThread, threadOf } from "./threads";
import { bubbleWorthy } from "./chat-bubbles";
import { offerBubble, offerEvent, retextBubble } from "./bubbles";
import { showToast } from "./toast";
import type { ChatMessage } from "./types";
import { showPanel } from "./view";

const seen = new Set<string>();
let lastChime = 0;

export const chatSoundOn = () => globalThis.localStorage?.getItem("fermi.chatSound") !== "off";

function chatInView(msg: ChatMessage) {
  const v = getState().view;
  return chatShows({ panelOpen: v.layout.panel !== "hidden", tab: v.panel.tab ?? "", visible: document.visibilityState === "visible", thread: currentThread() }, threadOf(msg));
}

/** A short two-note chime, quiet enough not to talk over the voice. At most one per 1.5 s. */
export function chime() {
  if (!chatSoundOn() || Date.now() - lastChime < 1500) return;
  lastChime = Date.now();
  try {
    const ctx = audioCtx();
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.connect(ctx.destination);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    for (const [f, at] of [[880, 0], [1318.5, 0.11]] as const) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = f;
      o.connect(g);
      o.start(t + at);
      o.stop(t + 0.45);
    }
  } catch {
    /* no audio yet (before the first click): the toast still shows */
  }
}

/** Called for every chat message the server pushes (not the snapshot). prev: the same message before this push, if
 *  the app had it: an update toasts only when it turns a progress card into the answer (B17). */
export function onChatMessage(msg: ChatMessage & { job?: string; status?: string }, prev?: ChatMessage & { job?: string; status?: string }) {
  if (!answerArrived(prev, msg)) return void retextBubble(msg);
  const key = prev ? `${msg.id}:answer` : msg.id;
  if (seen.has(key)) return;
  seen.add(key);
  if (getState().ended || chatInView(msg)) return;
  // B152 (chat A): an agenda move hangs under the agenda pill; a written line under its speaker's orb, the chat panel
  // staying closed. A page that draws no bubbles (a phone) keeps the toast.
  if (msg.who === "system") return void offerEvent(msg);
  const bubbled = bubbleWorthy(msg, getIds().human) && offerBubble(msg);
  if (msg.who === getIds().human || msg.job || msg.spoken || msg.gone || !msg.text?.trim()) return; // B59: a copy of speech is no news
  chime();
  if (bubbled) return;
  showToast({
    who: msg.who,
    text: `${nameOf(msg.who)}: ${previewOf(msg.text)}`,
    action: { label: "Open chat", kind: "show", run: () => showPanel("chat") },
    duration: 8000,
  });
}
