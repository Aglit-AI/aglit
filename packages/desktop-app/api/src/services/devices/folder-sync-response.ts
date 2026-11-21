/** Enforce the limit as bytes arrive, including responses without Content-Length. */
export function folderSyncJson(response: Response, limit: number, description: string) {
  if (!response.body) throw Error('Missing ' + description);
  let size = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) throw Error(description + ' exceeds limits');
      controller.enqueue(chunk);
    },
  }));
  return new Response(body).json();
}
