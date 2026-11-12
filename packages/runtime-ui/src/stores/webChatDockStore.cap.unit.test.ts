import {
  MAX_OPEN_DOCK_CHATS,
  type MiniChatDescriptor,
  miniChatIdentityKey,
  useWebChatDockStore,
} from "./webChatDockStore";
import { restoredDockScrollLeft } from "../components/chat/multi-chat/webChatDockLayout";

jest.mock("../config/api-auth-storage", () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: "aglit:test-credentials-changed",
}));

const ACCOUNT = "email:allen@aglit.ai";
const OTHER_ACCOUNT = "email:someone@aglit.ai";
const dockKey = (account: string) => `aglit:web-chat-dock:v2:${account}`;
const descriptor = (index: number): MiniChatDescriptor => ({
  sessionId: `session-${index}`,
  employeeId: index % 2 ? "aglit-miki-agent" : "aglit-agle-agent",
  deviceId: index % 2 ? "miki-device" : "agle-device",
  title: `Chat ${index}`,
  participants: [{ id: "requester", name: "Requester" }],
});

beforeEach(() => {
  if (typeof window === "undefined") {
    const memory = new Map<string, string>();
    (globalThis as { window: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (key) => memory.get(key) ?? null,
        setItem: (key, value) => {
          memory.set(key, value);
        },
        removeItem: (key) => {
          memory.delete(key);
        },
        clear: () => memory.clear(),
        key: (index) => [...memory.keys()][index] ?? null,
        get length() {
          return memory.size;
        },
      } as Storage,
    };
  } else {
    window.localStorage.clear();
  }
  useWebChatDockStore.setState({
    accountScopeKey: null,
    chatRevealRequest: null,
    chats: [],
    viewedUpdates: {},
    viewedUpdateEpoch: 0,
  });
});

it("restores only the newest fifty cross-device windows and keeps their exact owners", () => {
  const saved = Array.from({ length: 54 }, (_, index) => descriptor(index));
  window.localStorage.setItem(dockKey(ACCOUNT), JSON.stringify(saved));

  useWebChatDockStore.getState().setAccountScope(ACCOUNT);

  const restored = useWebChatDockStore.getState().chats;
  expect(restored.map((chat) => chat.sessionId)).toEqual(
    saved.slice(-MAX_OPEN_DOCK_CHATS).map((chat) => chat.sessionId),
  );
  expect(restored.at(-1)).toMatchObject({
    sessionId: "session-53",
    employeeId: "aglit-miki-agent",
    deviceId: "miki-device",
  });
  expect(
    JSON.parse(window.localStorage.getItem(dockKey(ACCOUNT)) || "[]"),
  ).toHaveLength(50);
});

it("bounds new windows without carrying them into another account", () => {
  useWebChatDockStore.getState().setAccountScope(ACCOUNT);
  useWebChatDockStore
    .getState()
    .openChats(
      Array.from({ length: MAX_OPEN_DOCK_CHATS }, (_, index) =>
        descriptor(index),
      ),
    );
  expect(useWebChatDockStore.getState().chats).toHaveLength(50);
  useWebChatDockStore.getState().openChat(descriptor(50));
  expect(
    useWebChatDockStore.getState().chats.map((chat) => chat.sessionId),
  ).toEqual(
    Array.from(
      { length: MAX_OPEN_DOCK_CHATS },
      (_, index) => `session-${index + 1}`,
    ),
  );
  expect(useWebChatDockStore.getState().chatRevealRequest?.identityKey).toBe(
    miniChatIdentityKey(descriptor(50)),
  );

  useWebChatDockStore.getState().setAccountScope(OTHER_ACCOUNT);
  expect(useWebChatDockStore.getState().chats).toEqual([]);
  useWebChatDockStore.getState().setAccountScope(ACCOUNT);
  expect(useWebChatDockStore.getState().chats.at(-1)).toMatchObject(
    descriptor(50),
  );
});

it("keeps two authorized device owners distinct when their session IDs coincide", () => {
  const first = descriptor(0);
  const second = { ...descriptor(1), sessionId: first.sessionId };
  useWebChatDockStore.getState().setAccountScope(ACCOUNT);
  useWebChatDockStore.getState().openChats([first, second]);

  expect(useWebChatDockStore.getState().chats.map(miniChatIdentityKey)).toEqual(
    [miniChatIdentityKey(first), miniChatIdentityKey(second)],
  );
  useWebChatDockStore.getState().setAccountScope(null);
  useWebChatDockStore.getState().setAccountScope(ACCOUNT);
  expect(useWebChatDockStore.getState().chats.map(miniChatIdentityKey)).toEqual(
    [miniChatIdentityKey(first), miniChatIdentityKey(second)],
  );
});

it("reveals the newest restored window when the saved offset is missing or zero", () => {
  expect(restoredDockScrollLeft(null, 3600)).toBe(3600);
  expect(restoredDockScrollLeft(0, 3600)).toBe(3600);
  expect(restoredDockScrollLeft(640, 3600)).toBe(640);
});
