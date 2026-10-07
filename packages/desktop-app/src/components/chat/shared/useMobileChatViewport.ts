import { useLayoutEffect } from "react";

const owners = new Set<symbol>();
let releaseViewport: (() => void) | null = null;

/** Size the chat shell to the keyboard's visible area without moving its header. */
export function useMobileChatViewport(): void {
  useLayoutEffect(() => {
    const nativeBridge = (
      window as Window & {
        ReactNativeWebView?: { postMessage?: (message: string) => void };
      }
    ).ReactNativeWebView;
    if (!nativeBridge?.postMessage || !window.visualViewport) return;
    const owner = Symbol();
    owners.add(owner);
    if (!releaseViewport) {
      const root = document.documentElement;
      const viewport = window.visualViewport;
      const update = () => {
        root.dataset.aglitMobileChatViewport = "true";
        root.style.setProperty(
          "--aglit-mobile-chat-viewport-height",
          Math.round(viewport.height) + "px",
        );
      };
      update();
      viewport.addEventListener("resize", update);
      viewport.addEventListener("scroll", update);
      window.addEventListener("resize", update);
      releaseViewport = () => {
        viewport.removeEventListener("resize", update);
        viewport.removeEventListener("scroll", update);
        window.removeEventListener("resize", update);
        delete root.dataset.aglitMobileChatViewport;
        root.style.removeProperty("--aglit-mobile-chat-viewport-height");
      };
    }
    return () => {
      owners.delete(owner);
      if (!owners.size) {
        releaseViewport?.();
        releaseViewport = null;
      }
    };
  }, []);
}
