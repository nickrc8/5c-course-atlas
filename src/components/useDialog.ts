import { useEffect, useRef } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
/** Open dialogs, newest last. Only the top one answers the keyboard. */
const stack: HTMLElement[] = [];

/** Modal keyboard behavior: focus moves in, Tab stays in, Escape closes, focus returns. */
export function useDialog<T extends HTMLElement>(open: boolean, onClose: () => void, returnTo?: string) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const before = document.activeElement as HTMLElement | null;
    stack.push(el);
    document.body.style.overflow = "hidden";
    const items = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length > 0);
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? items()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === "Escape") { e.stopImmediatePropagation(); close.current(); return; }
      if (e.key !== "Tab") return;
      const list = items();
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1];
      const inside = el.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(el), 1);
      if (!stack.length) document.body.style.overflow = "";
      // the opener may have been re-rendered (the Ask Atlas button), so fall back to a selector
      setTimeout(() => {
        const target = before?.isConnected && before !== document.body ? before : returnTo ? document.querySelector<HTMLElement>(returnTo) : null;
        target?.focus();
      });
    };
  }, [open, returnTo]);
  return ref;
}
