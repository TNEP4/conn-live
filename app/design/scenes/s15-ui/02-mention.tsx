import { Room } from "../../harness/room";
import { Soon } from "./_soon";

export const meta = { title: "B196: the mention orb sits on the text line", viewport: "laptop", description: "An agent named in a posted line and in the composer: its tiny orb is 1em and centred on the line, in both places." };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function compose() {
  const box = document.querySelector<HTMLElement>("[aria-label='Message']")!;
  box.focus({ preventScroll: true });
  document.execCommand("insertText", false, "Ask @");
  for (let i = 0; i < 40; i++) {
    const opt = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((e) => /^@?Claude/.test(e.textContent || ""));
    if (opt) {
      const r = opt.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.x + 10, clientY: r.y + 10, pointerType: "mouse", isPrimary: true, pointerId: 1 };
      opt.dispatchEvent(new PointerEvent("pointerdown", o)); opt.dispatchEvent(new MouseEvent("mousedown", o));
      opt.dispatchEvent(new PointerEvent("pointerup", o)); opt.dispatchEvent(new MouseEvent("mouseup", o)); opt.click();
      break;
    }
    await wait(20);
  }
  await wait(30);
  box.focus({ preventScroll: true });
  document.execCommand("insertText", false, " to compare it with Notion");
}

export default () => (
  <>
    <Room panel="open" panelTab="chat" before={(h) => h.chat.push({ id: "m-at", time: new Date().toISOString(), who: "human", via: "chat", text: "Can **@Claude** check the trial length, and **@Neon** the yearly price?" })} />
    <Soon sel="[aria-label='Message']" f={compose} />
  </>
);
