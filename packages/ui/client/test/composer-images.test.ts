import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer, type ComposerProps } from "../src/components/Composer.js";

/**
 * Hosted chat (chat.openference.com) is a plain chat: no agent menu. It still has to let a person
 * add a picture, because the model they picked reads it directly. The composer once hid the plus
 * for every plain chat, so a hosted user had no way to attach or paste an image at all.
 */

function render(over: Partial<ComposerProps>): string {
  const props: ComposerProps = {
    value: "",
    models: [],
    selectedModel: "DeepSeek-V4.1-Flash-1017-Uncensored",
    approvalMode: "ask-first",
    canSend: false,
    streaming: false,
    hasEvents: false,
    onChange: () => {},
    onSend: () => {},
    onSelectModel: () => {},
    onSelectApproval: () => {},
    ...over,
  };
  return renderToStaticMarkup(createElement(Composer, props));
}

test("hosted plain chat shows a plus that adds images", () => {
  const html = render({ plainChat: true, images: [], onImagesChange: () => {} });
  assert.match(html, /aria-label="Add images"/);
});

test("hosted plain chat offers the picker images only, never files it would drop", () => {
  const html = render({ plainChat: true, images: [], onImagesChange: () => {} });
  assert.match(html, /type="file"[^>]*accept="image\/\*"|accept="image\/\*"[^>]*type="file"/);
});

test("hosted plain chat keeps the agent menu out: no insert menu, no mode or goal items", () => {
  const html = render({ plainChat: true, images: [], onImagesChange: () => {} });
  assert.doesNotMatch(html, /title="Insert"/);
  assert.doesNotMatch(html, /aria-haspopup="menu"[^>]*title="Insert"/);
});

test("a plain chat with no image handler shows no plus at all", () => {
  const html = render({ plainChat: true });
  assert.doesNotMatch(html, /aria-label="Add images"/);
});

test("the agent composer keeps its Insert menu and an unrestricted file picker", () => {
  const html = render({ plainChat: false, images: [], onImagesChange: () => {} });
  assert.match(html, /title="Insert"/);
  assert.doesNotMatch(html, /aria-label="Add images"/);
  assert.doesNotMatch(html, /accept="image\/\*"/);
});

test("attached images show as chips in a plain chat", () => {
  const html = render({
    plainChat: true,
    onImagesChange: () => {},
    images: [{ id: "i1", name: "bug.png", mediaType: "image/png", base64: "AAAA" }],
  });
  assert.match(html, /chip--image/);
  // The tile is a preview of the picture itself, with its name as the accessible label.
  assert.match(html, /<img[^>]*class="chip__thumb"[^>]*src="data:image\/png;base64,AAAA"/);
  assert.match(html, /alt="bug\.png"/);
});
