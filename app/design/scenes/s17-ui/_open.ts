// act as soon as the element is on screen (a frame's `then` can come after the shot): press it as a pointer would
const press = (b: Element, at?: (r: DOMRect) => [number, number]) => {
  const r = b.getBoundingClientRect();
  const [x, y] = at ? at(r) : [r.x + r.width / 2, r.y + r.height / 2];
  const o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: x, clientY: y, pointerType: "mouse", isPrimary: true, pointerId: 1 };
  b.dispatchEvent(new PointerEvent("pointerdown", o)); b.dispatchEvent(new MouseEvent("mousedown", o));
  b.dispatchEvent(new PointerEvent("pointerup", o)); b.dispatchEvent(new MouseEvent("mouseup", o));
  if (b instanceof HTMLButtonElement) b.click();
};
export function pressSoon(find: () => Element | null | undefined, at?: (r: DOMRect) => [number, number]) {
  const t0 = Date.now();
  const go = () => {
    const b = find();
    if (!b) return void (Date.now() - t0 < 3000 && setTimeout(go, 30));
    press(b, at);
  };
  setTimeout(go, 0);
}
/** open a picker: the button whose words match */
export const openSoon = (label: RegExp) => pressSoon(() => [...document.querySelectorAll("button")].find((e) => label.test((e.textContent || "").trim())));
