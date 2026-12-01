import { useEffect, useRef } from "react";

/**
 * Marks an element as actively scrolling for a short moment after each scroll
 * event. Paired with the `.scroll-autohide` styles, this keeps a scrollbar
 * invisible until the user actually scrolls.
 */
export function useScrollHint<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: number | undefined;
    const onScroll = () => {
      el.setAttribute("data-scrolling", "true");
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => el.removeAttribute("data-scrolling"), 900);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  return ref;
}
