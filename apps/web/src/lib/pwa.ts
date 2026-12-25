import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let splashDismissScheduled = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.matchMedia("(display-mode: window-controls-overlay)").matches ||
    nav.standalone === true
  );
}

/**
 * Smoothly dismisses the Frame-0 animated PWA boot splash (#pwa-splash)
 * once the app is ready, ensuring the logo draw animation completes cleanly
 * before cross-fading into the workspace. Safe to call multiple times.
 */
export function dismissPwaSplash(): void {
  if (typeof window === "undefined" || splashDismissScheduled) return;
  const el = document.getElementById("pwa-splash");
  if (!el) return;
  if (document.documentElement.dataset.pwaSplash !== "active") {
    el.remove();
    return;
  }

  splashDismissScheduled = true;
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const minDisplayMs = prefersReduced ? 220 : 920;
  const startedAt =
    (window as Window & { __TRACKERDO_SPLASH_START__?: number }).__TRACKERDO_SPLASH_START__ ?? 0;
  const elapsed = startedAt > 0 ? performance.now() - startedAt : minDisplayMs;
  const waitMs = Math.max(0, minDisplayMs - elapsed);

  window.setTimeout(() => {
    el.classList.add("pwa-splash-exit");
    const cleanup = () => {
      delete document.documentElement.dataset.pwaSplash;
      el.remove();
    };
    el.addEventListener("transitionend", cleanup, { once: true });
    window.setTimeout(cleanup, 460);
  }, waitMs);
}

export function initPwa(): void {
  if (typeof window === "undefined") return;

  // Hard safety net so the animated splash can never stay stuck if session check is slow
  if (document.documentElement.dataset.pwaSplash === "active") {
    window.setTimeout(() => {
      dismissPwaSplash();
    }, 2800);
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    notify();
  });

  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Non-blocking: app continues without offline cache if SW registration fails
      });
    });
  }
}

export function usePwaInstall() {
  const [canInstall, setCanInstall] = useState(() => Boolean(deferredPrompt) && !isStandalonePwa());

  useEffect(() => {
    const sync = () => {
      setCanInstall(Boolean(deferredPrompt) && !isStandalonePwa());
    };
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const promptInstall = async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    deferredPrompt = null;
    notify();
    return choice.outcome === "accepted";
  };

  return { canInstall, promptInstall };
}
