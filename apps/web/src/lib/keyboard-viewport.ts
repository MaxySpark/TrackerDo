const KEYBOARD_VIEWPORT_EVENT = "trackerdo:keyboard-viewport";

export interface KeyboardViewportDetail {
  open: boolean;
  height: number;
  inset: number;
  offsetTop: number;
}

export function subscribeKeyboardViewport(
  listener: (detail: KeyboardViewportDetail) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<KeyboardViewportDetail>;
    if (custom.detail) listener(custom.detail);
  };
  window.addEventListener(KEYBOARD_VIEWPORT_EVENT, handler);
  return () => window.removeEventListener(KEYBOARD_VIEWPORT_EVENT, handler);
}

function isEditableElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return (
      type !== "checkbox" &&
      type !== "radio" &&
      type !== "button" &&
      type !== "submit" &&
      type !== "reset" &&
      type !== "file" &&
      type !== "range" &&
      type !== "color" &&
      type !== "hidden"
    );
  }
  return el.isContentEditable || el.getAttribute("contenteditable") === "true";
}

function isMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(pointer: coarse), (max-width: 1023px)").matches;
}

function findScrollParent(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      cur.scrollHeight > cur.clientHeight + 2
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getActiveCaretOrElementRect(el: HTMLElement): DOMRect {
  if (el.isContentEditable) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (el.contains(range.startContainer)) {
        const rects = range.getClientRects();
        const caretRect =
          rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
        if (caretRect && (caretRect.width > 0 || caretRect.height > 0)) {
          return caretRect;
        }
      }
    }
  }
  return el.getBoundingClientRect();
}

function ensureFocusedFieldVisible(el: HTMLElement): void {
  // Pinned bottom chat composers ride directly on top of the shrunk visual viewport drawer
  if (el.closest("[data-keyboard-composer]")) return;

  const vv = window.visualViewport;
  const vvHeight = vv ? vv.height : window.innerHeight;
  const vvTop = vv ? vv.offsetTop : 0;

  const scrollParent = findScrollParent(el);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

  const rect = getActiveCaretOrElementRect(el);
  if (rect.height === 0 && rect.width === 0) return;

  if (scrollParent) {
    const containerRect = scrollParent.getBoundingClientRect();
    const visibleTop = Math.max(containerRect.top, vvTop) + 16;
    const visibleBottom = Math.min(containerRect.bottom, vvTop + vvHeight) - 20;
    if (visibleBottom <= visibleTop) return;

    const clippedBottom = rect.bottom > visibleBottom;
    const clippedTop = rect.top < visibleTop;
    if (!clippedBottom && !clippedTop) return;

    // Position the focused writing area in the upper portion above the keyboard
    const targetTop = visibleTop + Math.min(48, Math.max(12, (visibleBottom - visibleTop) * 0.18));
    const delta = rect.top - targetTop;
    scrollParent.scrollTo({
      top: Math.max(0, scrollParent.scrollTop + delta),
      behavior,
    });
    return;
  }

  const headerClearance = 68;
  const visibleTop = vvTop + headerClearance;
  const visibleBottom = vvTop + vvHeight - 20;
  if (visibleBottom <= visibleTop) return;

  const clippedBottom = rect.bottom > visibleBottom;
  const clippedTop = rect.top < visibleTop;
  if (!clippedBottom && !clippedTop) return;

  const targetTop = visibleTop + Math.min(56, Math.max(12, (visibleBottom - visibleTop) * 0.2));
  const delta = rect.top - targetTop;
  window.scrollBy({ top: delta, behavior });
}

let initialized = false;

export function initKeyboardViewport(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  const root = document.documentElement;
  let lastOrientation = window.innerWidth > window.innerHeight ? "landscape" : "portrait";
  let baselineHeight = window.innerHeight;
  let wasKeyboardOpen = false;
  const scrollTimers: number[] = [];

  const clearScrollTimers = () => {
    while (scrollTimers.length > 0) {
      const id = scrollTimers.pop();
      if (id !== undefined) window.clearTimeout(id);
    }
  };

  const scheduleReveal = (target: HTMLElement | null) => {
    clearScrollTimers();
    if (!target || !isMobileViewport()) return;
    // Two passes: immediate after layout shrink + post iOS/Android keyboard animation (~260ms)
    for (const delay of [80, 280]) {
      const id = window.setTimeout(() => {
        if (document.activeElement === target || target.contains(document.activeElement)) {
          ensureFocusedFieldVisible(target);
        }
      }, delay);
      scrollTimers.push(id);
    }
  };

  const syncViewport = () => {
    const mobile = isMobileViewport();
    const orientation = window.innerWidth > window.innerHeight ? "landscape" : "portrait";
    if (orientation !== lastOrientation) {
      lastOrientation = orientation;
      baselineHeight = window.innerHeight;
    }

    const active = document.activeElement;
    const editableFocused = isEditableElement(active);
    const vv = window.visualViewport;
    const vvHeight = vv ? vv.height : window.innerHeight;
    const vvOffsetTop = vv ? vv.offsetTop : 0;

    if (!editableFocused && window.innerHeight > baselineHeight) {
      baselineHeight = window.innerHeight;
    } else if (!editableFocused && baselineHeight - window.innerHeight > 200) {
      // Handle split-screen / external resize when idle
      baselineHeight = window.innerHeight;
    }

    const inset = Math.max(0, Math.round(window.innerHeight - vvHeight - vvOffsetTop));
    const shrunkFromBaseline =
      editableFocused && baselineHeight > 0 && baselineHeight - vvHeight > 110;
    const keyboardOpen = mobile && (inset > 100 || shrunkFromBaseline);

    root.style.setProperty("--keyboard-inset", `${keyboardOpen ? inset : 0}px`);
    root.style.setProperty("--vv-offset-top", `${keyboardOpen ? Math.round(vvOffsetTop) : 0}px`);
    root.style.setProperty(
      "--app-viewport-height",
      keyboardOpen ? `${Math.round(vvHeight)}px` : "100dvh",
    );

    if (keyboardOpen) {
      root.dataset.keyboardOpen = "true";
    } else {
      delete root.dataset.keyboardOpen;
    }

    if (keyboardOpen !== wasKeyboardOpen || keyboardOpen) {
      window.dispatchEvent(
        new CustomEvent<KeyboardViewportDetail>(KEYBOARD_VIEWPORT_EVENT, {
          detail: {
            open: keyboardOpen,
            height: Math.round(vvHeight),
            inset: keyboardOpen ? inset : 0,
            offsetTop: keyboardOpen ? Math.round(vvOffsetTop) : 0,
          },
        }),
      );
    }

    if (keyboardOpen && !wasKeyboardOpen && editableFocused) {
      scheduleReveal(active);
    }
    wasKeyboardOpen = keyboardOpen;
  };

  const onFocusIn = (ev: FocusEvent) => {
    if (!isMobileViewport()) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!isEditableElement(target)) return;
    syncViewport();
    scheduleReveal(target);
  };

  const onFocusOut = () => {
    clearScrollTimers();
    window.setTimeout(syncViewport, 120);
  };

  const vv = window.visualViewport;
  vv?.addEventListener("resize", syncViewport);
  vv?.addEventListener("scroll", syncViewport);
  window.addEventListener("resize", syncViewport);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);

  syncViewport();
}
