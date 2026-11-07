import { useLayoutEffect } from "react";

import { mobileNativeRuntimeBridge } from "../../../api/private-native-runtime";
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
      const appRoot = document.getElementById('root');
      const nativeMobile = Boolean(mobileNativeRuntimeBridge());
      if (nativeMobile) root.dataset.aglitNativeRuntime = "mobile";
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
          // WebKit also scrolls overflow:hidden ancestors to reveal a focused
          // editor. Reset the app root as well as the document; nested chat
          // panels retain their own scroll positions.
          for (const element of [root, document.body, appRoot]) {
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
        if (nativeMobile) {
          root.dataset.aglitMobileStreamFullscreen = document.querySelector(
            '.aglit-new-chat-desktop-frame.is-mobile-stream-expanded, .aglit-new-chat-desktop-frame.is-remote-launched-desktop, [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]',
          ) ? "true" : "false";
        }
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
        if ([window, document, root, document.body, appRoot].some(target => target === event.target)) {
          update();
        }
      };
      update();
      const nativeStreamObserver = nativeMobile ? new MutationObserver(update) : null;
      nativeStreamObserver?.observe(document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["class", "data-aglit-stream-fullscreen"],
      });
      viewport.addEventListener("resize", update);
      viewport.addEventListener("scroll", update);
      window.addEventListener("resize", update);
      window.addEventListener("scroll", onOuterScroll, true);
      window.addEventListener("aglitMobileBridgeReady", update);
      document.addEventListener("focusin", update);
      document.addEventListener("focusout", update);
      releaseViewport = () => {
        nativeStreamObserver?.disconnect();
        if (nativeMobile) { delete root.dataset.aglitNativeRuntime; delete root.dataset.aglitMobileStreamFullscreen; }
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
