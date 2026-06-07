// Test setup file for Jest
import 'reflect-metadata';
import '@testing-library/jest-dom';
import { TextDecoder, TextEncoder } from 'util';
import { MessageChannel, MessagePort } from 'worker_threads';
import { ReadableStream, TransformStream, WritableStream } from 'stream/web';

// Mock fetch globally for tests
global.fetch = jest.fn();

if (!global.TextEncoder) {
  global.TextEncoder = TextEncoder;
}

if (!global.TextDecoder) {
  global.TextDecoder = TextDecoder as typeof global.TextDecoder;
}

const testGlobal = globalThis as typeof globalThis & {
  ReadableStream?: typeof ReadableStream;
  WritableStream?: typeof WritableStream;
  TransformStream?: typeof TransformStream;
  MessageChannel?: typeof MessageChannel;
  MessagePort?: typeof MessagePort;
};

testGlobal.ReadableStream ??= ReadableStream;
testGlobal.WritableStream ??= WritableStream;
testGlobal.TransformStream ??= TransformStream;
testGlobal.MessageChannel ??= MessageChannel;
testGlobal.MessagePort ??= MessagePort;

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: jest.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(), // deprecated
    removeListener: jest.fn(), // deprecated
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

// Mock ResizeObserver
global.ResizeObserver = jest.fn().mockImplementation(() => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}));

// Mock crypto.randomUUID
Object.defineProperty(global, 'crypto', {
  value: {
    randomUUID: () => 'test-uuid-' + Math.random().toString(36).substr(2, 9),
  },
});

// Mock setImmediate for Node.js compatibility in tests
global.setImmediate =
  global.setImmediate || ((fn: any, ...args: any[]) => setTimeout(fn, 0, ...args));

// Suppress console.log in tests unless explicitly needed
const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;

beforeAll(() => {
  console.log = jest.fn();
  console.error = jest.fn();
  console.warn = jest.fn();
});

afterAll(() => {
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
});

// Reset mocks between tests
beforeEach(() => {
  jest.clearAllMocks();
  (global.fetch as jest.Mock).mockClear();
});
