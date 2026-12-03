declare module 'virtual:aglit-console-locale/en' {
  const translation: Record<string, unknown>;
  export default translation;
}

declare module 'virtual:aglit-console-locale/loaders' {
  const loaders: Partial<Record<string, () => Promise<{ default: Record<string, unknown> }>>>;
  export default loaders;
}
