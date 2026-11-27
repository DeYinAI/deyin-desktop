import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UserBubbleImages } from "../src/components/UserBubbleImages.js";
import { saveThreadImages } from "../src/threadImages.js";

/**
 * A picture a user sends has to show in their own message, above the text. The thread event keeps
 * only a reference to the stored bytes, so saving must never block the send and the bubble must
 * render one card per saved picture.
 */

const png = { mediaType: "image/png", base64: "AAAA" };
const jpg = { mediaType: "image/jpeg", base64: "BBBB" };

test("each picture is saved under the thread and comes back as a reference, in order", async () => {
  const calls: Array<{ threadId: string; mediaType: string; base64: string }> = [];
  const refs = await saveThreadImages("t1", [png, jpg], async (threadId, input) => {
    calls.push({ threadId, ...input });
    return { file: `${input.mediaType === "image/png" ? "a" : "b"}.img` };
  });
  assert.deepEqual(refs, [{ file: "a.img" }, { file: "b.img" }]);
  assert.deepEqual(calls, [
    { threadId: "t1", mediaType: "image/png", base64: "AAAA" },
    { threadId: "t1", mediaType: "image/jpeg", base64: "BBBB" },
  ]);
});

test("no pictures means nothing is saved and no references", async () => {
  let called = false;
  const refs = await saveThreadImages("t1", [], async () => {
    called = true;
    return { file: "x.png" };
  });
  assert.equal(refs, undefined);
  assert.equal(called, false);
});

test("a picture that fails to save is dropped; the others still show", async () => {
  const refs = await saveThreadImages("t1", [png, jpg], async (_id, input) => {
    if (input.mediaType === "image/png") throw new Error("quota exceeded");
    return { file: "b.jpg" };
  });
  assert.deepEqual(refs, [{ file: "b.jpg" }]);
});

test("if every save fails the send still proceeds with no references (never throws)", async () => {
  const refs = await saveThreadImages("t1", [png, jpg], async () => {
    throw new Error("IndexedDB unavailable");
  });
  assert.equal(refs, undefined);
});

test("a save that throws synchronously is handled like a rejection", async () => {
  const refs = await saveThreadImages("t1", [png], () => {
    throw new Error("images api missing");
  });
  assert.equal(refs, undefined);
});

test("the bubble renders one card per picture, wrapped in the images strip", () => {
  const html = renderToStaticMarkup(
    createElement(UserBubbleImages, { threadId: "t1", images: [{ file: "a.png" }, { file: "b.png" }] }),
  );
  assert.match(html, /class="bubble__images"/);
  assert.equal((html.match(/class="inline-image"/g) ?? []).length, 2);
});

test("the bubble renders nothing for an empty list", () => {
  const html = renderToStaticMarkup(createElement(UserBubbleImages, { threadId: "t1", images: [] }));
  assert.equal(html, "");
});
