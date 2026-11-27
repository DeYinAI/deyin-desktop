import type { ThreadImageRef } from "@deyin/host-core/shared";

type SaveThreadImage = (
  threadId: string,
  input: { base64: string; mediaType: string },
) => Promise<{ file: string }>;

/**
 * Keep the pictures a user is sending in the thread's image store so the message bubble can show
 * them. This is display only: the model already gets the bytes from the composer draft, so a store
 * failure (private browsing, quota) must never block the send. A picture that cannot be kept is
 * simply not shown.
 */
export async function saveThreadImages(
  threadId: string,
  images: ReadonlyArray<{ mediaType: string; base64: string }>,
  save: SaveThreadImage,
): Promise<ThreadImageRef[] | undefined> {
  if (images.length === 0) return undefined;
  const saved = await Promise.all(
    images.map(({ mediaType, base64 }) =>
      // Promise.resolve().then so a synchronous throw from `save` is caught like a rejection.
      Promise.resolve()
        .then(() => save(threadId, { mediaType, base64 }))
        .then(({ file }): ThreadImageRef => ({ file }))
        .catch(() => null),
    ),
  );
  const refs = saved.filter((ref): ref is ThreadImageRef => ref !== null);
  return refs.length > 0 ? refs : undefined;
}
