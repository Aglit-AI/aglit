import { useLayoutEffect } from "react";

import { detectMobileEmbed } from "../../../utils/mobileEmbed";

const owners = new Set<symbol>();
let releaseViewport: (() => void) | null = null;

/** Size the chat shell to the keyboard's visible area without moving its header. */
export function useMobileChatViewport(): void {
  useLayoutEffect(() => {
    const owner = Symbol();
    let ownsViewport = false;
    const acquireViewport = () => {
      if (ownsViewport || !detectMobileEmbed() || !window.visualViewport) return;
      ownsViewport = true;
      owners.add(owner);
      if (releaseViewport) return;
      const root = document.documentElement;
      const viewport = window.visualViewport;
      let frame = 0;
      let resettingScroll = false;
      const resetOuterScroll = () => {
        if (resettingScroll || root.dataset.aglitMobileStreamFullscreen === "true") return;
        resettingScroll = true;
        try {
          // Older native bridges call scrollIntoView after focus. The chat owns
          // its visible height, so only nested panels should scroll.
          if (window.scrollX || window.scrollY || viewport.offsetTop > 0) {
            window.scrollTo({ left: 0, top: 0, behavior: "instant" });
          }
          for (const element of [root, document.body]) {
            if (element && (element.scrollLeft || element.scrollTop)) {
              element.scrollTo({ left: 0, top: 0, behavior: "instant" });
            }
          }
        } finally {
          resettingScroll = false;
        }
      };
      const update = () => {
        if (resettingScroll) return;
        root.dataset.aglitMobileChatViewport = "true";
        // The shell is anchored at layout y=0. During native rotation the visual
        // viewport can stay panned, so its bottom includes that top offset.
        const visibleBottom = viewport.height + Math.max(0, viewport.offsetTop);
        root.style.setProperty(
          "--aglit-mobile-chat-viewport-height",
          Math.round(visibleBottom) + "px",
        );
        resetOuterScroll();
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(resetOuterScroll);
      };
      const onOuterScroll = (event: Event) => {
        if ([window, document, root, document.body].some(target => target === event.target)) {
          update();
        }
      };
      update();
      viewport.addEventListener("resize", update);
      viewport.addEventListener("scroll", update);
      window.addEventListener("resize", update);
      window.addEventListener("scroll", onOuterScroll, true);
      window.addEventListener("aglitMobileBridgeReady", update);
      document.addEventListener("focusin", update);
      document.addEventListener("focusout", update);
      releaseViewport = () => {
        viewport.removeEventListener("resize", update);
        viewport.removeEventListener("scroll", update);
        window.removeEventListener("resize", update);
        window.removeEventListener("scroll", onOuterScroll, true);
        window.removeEventListener("aglitMobileBridgeReady", update);
        document.removeEventListener("focusin", update);
        document.removeEventListener("focusout", update);
        window.cancelAnimationFrame(frame);
        delete root.dataset.aglitMobileChatViewport;
        root.style.removeProperty("--aglit-mobile-chat-viewport-height");
      };
    };
    acquireViewport();
    window.addEventListener("aglitMobileBridgeReady", acquireViewport);
    return () => {
      window.removeEventListener("aglitMobileBridgeReady", acquireViewport);
      if (!ownsViewport) return;
      owners.delete(owner);
      if (!owners.size) {
        releaseViewport?.();
        releaseViewport = null;
      }
    };
  }, []);
}
