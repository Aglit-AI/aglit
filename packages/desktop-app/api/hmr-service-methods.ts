import { AsyncLocalStorage } from 'node:async_hooks';
import ts from 'typescript';

type Constructor = Function & { prototype: object };
type Methods = Map<PropertyKey, PropertyDescriptor>;
type Boundary = { prepare(candidate: Constructor): () => void };
type MethodOwner = {
  scope: AsyncLocalStorage<Map<Constructor, Methods>>;
  generations: Map<Constructor, Methods>;
  boundaries: WeakMap<Constructor, Boundary>;
};
// Source module re-evaluation must retain the owner of installed wrappers.
// Otherwise a second boundary captures those wrappers as original methods.
const ownerKey = Symbol.for('aglit.source-service-method-owner.v1');
const host = process as typeof process & { [ownerKey]?: MethodOwner };
const owner = host[ownerKey] ??= {
  scope: new AsyncLocalStorage<Map<Constructor, Methods>>(),
  generations: new Map<Constructor, Methods>(),
  boundaries: new WeakMap<Constructor, Boundary>(),
};
const { scope: serviceMethodScope, generations, boundaries } = owner;
const descriptors = (target: object): Methods => new Map(Reflect.ownKeys(target)
  .filter(key => key !== 'constructor').map(key => [key, Object.getOwnPropertyDescriptor(target, key)!]));

function layout(ctor: Constructor): string {
  const source = ts.createSourceFile('service.js', '(' + ctor.toString() + ')', ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let shape: string | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isClassExpression(node) || ts.isClassDeclaration(node)) {
      const retained = node.members.filter(member => ts.isConstructorDeclaration(member) || ts.isPropertyDeclaration(member));
      shape = ts.createPrinter({ removeComments: true }).printList(ts.ListFormat.MultiLine, ts.factory.createNodeArray(retained), source);
    } else ts.forEachChild(node, visit);
  };
  visit(source);
  if (shape === undefined) throw Error('Service constructor layout unavailable');
  return shape;
}

/** A development-only method boundary. Keep DI tokens, instances, fields and
 * static stores; an in-flight call retains its method generation across await. */
export function createServiceMethodBoundary(original: Constructor) {
  const existing = boundaries.get(original);
  if (existing) return existing;
  const initialLayout = layout(original);
  let current = descriptors(original.prototype);
  generations.set(original, current);
  const installed = new Set<PropertyKey>();
  const install = (key: PropertyKey, descriptor: PropertyDescriptor) => {
    if (installed.has(key)) return;
    const call = (kind: 'value' | 'get' | 'set', self: unknown, args: unknown[]) => {
      const selected = serviceMethodScope.getStore() ?? new Map(generations);
      const method = (selected.get(original) ?? current).get(key)?.[kind];
      if (typeof method !== 'function') throw Error('Service method unavailable: ' + String(key));
      return serviceMethodScope.run(selected, () => method.apply(self, args));
    };
    Object.defineProperty(original.prototype, key, {
      configurable: true, enumerable: descriptor.enumerable,
      ...(typeof descriptor.value === 'function'
        ? { writable: true, value: function(this: unknown, ...args: unknown[]) { return call('value', this, args); } }
        : { ...(descriptor.get ? { get: function(this: unknown) { return call('get', this, []); } } : {}),
            ...(descriptor.set ? { set: function(this: unknown, value: unknown) { return call('set', this, [value]); } } : {}) }),
    });
    installed.add(key);
  };
  for (const [key, descriptor] of current) install(key, descriptor);
  const boundary = {
    prepare(candidate: Constructor) {
      if (candidate === original) throw Error('Service candidate must contain fresh methods');
      if (layout(candidate) !== initialLayout) throw Error('Service constructor/state layout changed; explicit native update required');
      const next = descriptors(candidate.prototype);
      for (const key of current.keys()) {
        if (!next.has(key)) throw Error('Service method removed; explicit native update required: ' + String(key));
      }
      for (const [key, descriptor] of next) {
        const prior = current.get(key);
        if (prior && ((typeof prior.value === 'function') !== (typeof descriptor.value === 'function') ||
            Boolean(prior.get) !== Boolean(descriptor.get) || Boolean(prior.set) !== Boolean(descriptor.set)))
          throw Error('Service method/accessor shape changed; explicit native update required');
        if (typeof descriptor.value !== 'function' && !descriptor.get && !descriptor.set)
          throw Error('Only service methods/accessors accept HMR');
      }
      // Candidate methods may name their class's static lock/store. Alias that
      // data to the original owner rather than introducing a second store.
      for (const key of Reflect.ownKeys(original)) {
        if (['prototype', 'name', 'length', 'arguments', 'caller'].includes(String(key))) continue;
        const descriptor = Object.getOwnPropertyDescriptor(original, key)!;
        if ('value' in descriptor && typeof descriptor.value !== 'function')
          Object.defineProperty(candidate, key, descriptor);
      }
      return () => {
        for (const [key, descriptor] of next) install(key, descriptor);
        current = next;
        generations.set(original, next);
      };
    },
  };
  boundaries.set(original, boundary);
  return boundary;
}
