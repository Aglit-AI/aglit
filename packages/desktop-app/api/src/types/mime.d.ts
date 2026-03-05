declare module 'mime' {
  interface MimeModule {
    getType(value: string): string | null;
  }

  const mime: MimeModule;
  export default mime;
}
