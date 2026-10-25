import React, { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Pressable, type PressableProps, type View } from 'react-native';
import type { MobileStreamInput } from './mobileLiveStream';

type NativeView = Pick<View, 'measureInWindow'>;
export type DesktopInputBounds = { x: number; y: number; width: number; height: number };
type FocusedInput = Extract<MobileStreamInput, { type: 'type' | 'key' }>;
type Registration = {
  ref: React.RefObject<NativeView | null>;
  visible?: boolean;
  enabled?: boolean;
  onPress?(): void | Promise<void>;
  onFocus?(): void;
  onInput?(input: FocusedInput, signal?: AbortSignal): void | Promise<void>;
};
type Registered = { id: symbol; current(): Registration };
type SurfaceContext = {
  register(entry: Registered): () => void;
  focus(id: symbol): void;
  blur(id: symbol): void;
};
const Context = createContext<SurfaceContext | null>(null);
const finite = (value: number) => Number.isFinite(value);
const validBounds = (bounds: DesktopInputBounds | null | undefined): bounds is DesktopInputBounds => Boolean(bounds) &&
  [bounds!.x, bounds!.y, bounds!.width, bounds!.height].every(finite) && bounds!.width > 0 && bounds!.height > 0;
const visible = (entry: Registration) => entry.visible !== false && entry.enabled !== false && Boolean(entry.ref.current);

function measure(ref: NativeView | null): Promise<DesktopInputBounds | null> {
  if (!ref) return Promise.resolve(null);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 500);
    try {
      ref.measureInWindow((x, y, width, height) => {
        clearTimeout(timer);
        const bounds = { x, y, width, height };
        resolve(validBounds(bounds) ? bounds : null);
      });
    } catch { clearTimeout(timer); resolve(null); }
  });
}

export type DesktopInputSurfaceHandle = {
  /** Bounds are coordinates used by the viewer, not the viewer element's CSS size.
   * Desktop screen input uses canonical displayBounds; raw video input uses frame pixels.
   */
  dispatch(input: MobileStreamInput, coordinateBounds?: DesktopInputBounds, signal?: AbortSignal): Promise<boolean>;
  getNativeBounds(): Promise<DesktopInputBounds | null>;
  invalidateGeometry(): void;
};

export const DesktopInputSurface = forwardRef<DesktopInputSurfaceHandle, {
  surfaceRef: React.RefObject<NativeView | null>;
  getInputBounds?(input: MobileStreamInput): DesktopInputBounds | null;
  children: React.ReactNode;
}>(function DesktopInputSurface({ surfaceRef, getInputBounds, children }, ref) {
  const entries = useRef(new Map<symbol, Registered>());
  const focused = useRef<symbol | null>(null);
  // The viewer's keyboard belongs to another native WebView. Its focus must not
  // discard the field selected through the stream.
  const remoteFocused = useRef<symbol | null>(null);
  const pressed = useRef<{ x: number; y: number; coordinateSystem: string; time: number } | null>(null);
  const geometryGeneration = useRef(0);
  const invalidateGeometry = useCallback(() => {
    geometryGeneration.current += 1;
    pressed.current = null;
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; entries.current.clear(); focused.current = null; remoteFocused.current = null; };
  }, []);
  const context = useMemo<SurfaceContext>(() => ({
    register(entry) {
      entries.current.set(entry.id, entry);
      return () => { entries.current.delete(entry.id); if (focused.current === entry.id) focused.current = null; if (remoteFocused.current === entry.id) remoteFocused.current = null; };
    },
    focus(id) { if (entries.current.has(id)) { focused.current = id; if (remoteFocused.current !== id) remoteFocused.current = null; } },
    blur(id) { if (focused.current === id) focused.current = null; },
  }), []);
  const getNativeBounds = useCallback(() => measure(surfaceRef.current), [surfaceRef]);
  const dispatch = useCallback(async (input: MobileStreamInput, suppliedBounds?: DesktopInputBounds, signal?: AbortSignal) => {
    if (!mounted.current || signal?.aborted) return false;
    const generation = geometryGeneration.current;
    if (input.type === 'mouseDown') {
      pressed.current = input.clickType === 'left' ? { x: input.x, y: input.y, coordinateSystem: input.coordinateSystem, time: Date.now() } : null;
      return Boolean(pressed.current);
    }
    if (input.type === 'mouseUp') {
      const start = pressed.current; pressed.current = null;
      if (!start || input.clickType !== 'left' || input.coordinateSystem !== start.coordinateSystem ||
          Date.now() - start.time > 10000 || Math.hypot(input.x - start.x, input.y - start.y) > 12) return false;
      input = { ...input, type: 'click' };
    }
    if (input.type === 'focus') {
      if (!input.focused) { focused.current = null; remoteFocused.current = null; }
      return true;
    }
    if (input.type === 'type' || input.type === 'key') {
      const id = remoteFocused.current ?? focused.current;
      const entry = id ? entries.current.get(id)?.current() : undefined;
      if (!entry || !visible(entry) || !entry.onInput || (input.type === 'type' && input.text.length > 8192)) return false;
      await entry.onInput(input, signal);
      return true;
    }
    if (input.type !== 'click' || !['left', 'double'].includes(input.clickType) || !finite(input.x) || !finite(input.y)) return false;
    const coordinates = suppliedBounds ?? getInputBounds?.(input);
    if (!validBounds(coordinates)) return false;
    const rootView = surfaceRef.current;
    const root = await measure(rootView);
    if (!root || signal?.aborted || !mounted.current || generation !== geometryGeneration.current) return false;
    const x = (input.x - coordinates.x) * root.width / coordinates.width;
    const y = (input.y - coordinates.y) * root.height / coordinates.height;
    if (x < 0 || y < 0 || x >= root.width || y >= root.height) return false;
    // Later registrations take precedence when real control bounds overlap.
    // No synthetic regions or screen-wide touch injection are used.
    const candidates = [...entries.current.values()].reverse().filter(registered => {
      const entry = registered.current();
      return visible(entry) && Boolean(entry.onPress || entry.onFocus);
    });
    const measured = await Promise.all(candidates.map(async registered => ({
      registered, bounds: await measure(registered.current().ref.current),
    })));
    if (signal?.aborted || !mounted.current || surfaceRef.current !== rootView || generation !== geometryGeneration.current) return false;
    for (const { registered, bounds } of measured) {
      if (!bounds) continue;
      const left = bounds.x - root.x, top = bounds.y - root.y;
      if (x < left || y < top || x >= left + bounds.width || y >= top + bounds.height) continue;
      if (entries.current.get(registered.id) !== registered || !visible(registered.current())) return false;
      const entry = registered.current();
      if (entry.onInput) { remoteFocused.current = registered.id; focused.current = registered.id; entry.onFocus?.(); }
      else { focused.current = null; remoteFocused.current = null; }
      await entry.onPress?.();
      return true;
    }
    focused.current = null;
    remoteFocused.current = null;
    return false;
  }, [getInputBounds, surfaceRef]);
  useImperativeHandle(ref, () => ({ dispatch, getNativeBounds, invalidateGeometry }), [dispatch, getNativeBounds, invalidateGeometry]);
  return <Context.Provider value={context}>{children}</Context.Provider>;
});

/** Register only an owned field/control. Wire returned focus/blur callbacks to its
 * real React Native handlers; text/key input has no fallback destination.
 */
export function useDesktopInputRegistration(registration: Registration) {
  const surface = useContext(Context);
  const id = useRef(Symbol('desktop-input')).current;
  const latest = useRef(registration);
  latest.current = registration;
  useEffect(() => surface?.register({ id, current: () => latest.current }), [id, surface]);
  return {
    onFocus: useCallback(() => { surface?.focus(id); }, [id, surface]),
    onBlur: useCallback(() => { surface?.blur(id); }, [id, surface]),
  };
}

export function InputPressable({ onPress, inputVisible = true, disabled, ...props }: Omit<PressableProps, 'onPress'> & {
  onPress?: () => void;
  inputVisible?: boolean;
}) {
  const control = useRef<View>(null);
  useDesktopInputRegistration({ ref: control, visible: inputVisible, enabled: !disabled, onPress });
  return <Pressable {...props} ref={control} collapsable={false} disabled={disabled} onPress={onPress} />;
}
