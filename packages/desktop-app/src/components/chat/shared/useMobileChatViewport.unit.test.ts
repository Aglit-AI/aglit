/** @jest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { useMobileChatViewport } from "./useMobileChatViewport";

describe("native chat keyboard viewport", () => {
  const nativeWindow = window as Window & {
    ReactNativeWebView?: { postMessage: jest.Mock };
  };
  let viewport: EventTarget & { height: number; offsetTop: number };

  beforeEach(() => {
    viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });
    nativeWindow.ReactNativeWebView = { postMessage: jest.fn() };
  });

  afterEach(() => {
    delete nativeWindow.ReactNativeWebView;
  });

  it("shrinks and restores the native chat height when the keyboard opens and closes", () => {
    const { unmount } = renderHook(useMobileChatViewport);
    const height = () =>
      document.documentElement.style.getPropertyValue(
        "--aglit-mobile-chat-viewport-height",
      );
    expect(height()).toBe("800px");
    act(() => {
      viewport.height = 460;
      viewport.offsetTop = 70;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(height()).toBe("460px");
    act(() => {
      viewport.height = 800;
      viewport.offsetTop = 0;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(height()).toBe("800px");
    unmount();
    expect(height()).toBe("");
    expect(
      document.documentElement.dataset.aglitMobileChatViewport,
    ).toBeUndefined();
  });

  it("retains sizing while New Chat hands over to a mounted conversation", () => {
    const composer = renderHook(useMobileChatViewport);
    const chat = renderHook(useMobileChatViewport);
    composer.unmount();
    act(() => {
      viewport.height = 420;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(
      document.documentElement.style.getPropertyValue(
        "--aglit-mobile-chat-viewport-height",
      ),
    ).toBe("420px");
    chat.unmount();
    act(() => viewport.dispatchEvent(new Event("resize")));
    expect(
      document.documentElement.style.getPropertyValue(
        "--aglit-mobile-chat-viewport-height",
      ),
    ).toBe("");
  });

  it("leaves browser layout alone without the native bridge", () => {
    delete nativeWindow.ReactNativeWebView;
    const { unmount } = renderHook(useMobileChatViewport);
    expect(
      document.documentElement.dataset.aglitMobileChatViewport,
    ).toBeUndefined();
    unmount();
  });
});
