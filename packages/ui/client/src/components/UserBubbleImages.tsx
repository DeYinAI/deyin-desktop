import type { ThreadImageRef } from "@deyin/host-core/shared";
import { InlineImage } from "./InlineImage.js";

/**
 * The pictures a user sent with a message, shown above the text inside their bubble. Each tile is
 * the same lazily loaded, click-to-expand card generated images use.
 */
export function UserBubbleImages({ threadId, images }: { threadId: string; images: ThreadImageRef[] }) {
  if (images.length === 0) return null;
  return (
    <div className="bubble__images">
      {images.map((image) => (
        <InlineImage key={image.file} threadId={threadId} file={image.file} alt="Image you sent" />
      ))}
    </div>
  );
}
