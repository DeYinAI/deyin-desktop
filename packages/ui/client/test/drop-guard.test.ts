import assert from "node:assert/strict";
import test from "node:test";
import { installFileDropGuard } from "../src/dropGuard.js";

type Listener = (event: FakeDrag) => void;

interface FakeDrag {
  defaultPrevented: boolean;
  dataTransfer: { types: string[]; dropEffect: string } | null;
  preventDefault(): void;
}

/** A stand-in for `window` with just the two methods the guard uses; passed through `as never`. */
function fakeWindow() {
  const listeners = new Map<string, Listener[]>();
  return {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Listener) =>
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== fn)),
    fire(type: "dragover" | "drop", init: { types: string[]; handled?: boolean }): FakeDrag {
      const event: FakeDrag = {
        defaultPrevented: init.handled === true,
        dataTransfer: { types: init.types, dropEffect: "copy" },
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of listeners.get(type) ?? []) fn(event);
      return event;
    },
    count: (type: string) => (listeners.get(type) ?? []).length,
  };
}

test("a file dragged over bare UI is cancelled and marked as not droppable", () => {
  const win = fakeWindow();
  installFileDropGuard(win as never);

  const over = win.fire("dragover", { types: ["Files"] });
  assert.equal(over.defaultPrevented, true, "cancelling is what stops the browser opening the file");
  assert.equal(over.dataTransfer!.dropEffect, "none");
});

test("dropping a file on bare UI is cancelled, so nothing opens in place of the app", () => {
  const win = fakeWindow();
  installFileDropGuard(win as never);

  assert.equal(win.fire("drop", { types: ["Files"] }).defaultPrevented, true);
});

test("a real drop target keeps its own drop effect", () => {
  const win = fakeWindow();
  installFileDropGuard(win as never);

  // The composer's dragover handler has already run and cancelled the event.
  const over = win.fire("dragover", { types: ["Files"], handled: true });
  assert.equal(over.dataTransfer!.dropEffect, "copy");
});

test("in-app drags (text, custom types) are left alone", () => {
  const win = fakeWindow();
  installFileDropGuard(win as never);

  const over = win.fire("dragover", { types: ["text/plain"] });
  assert.equal(over.defaultPrevented, false);
  assert.equal(over.dataTransfer!.dropEffect, "copy");
  assert.equal(win.fire("drop", { types: ["application/x-deyin-tab"] }).defaultPrevented, false);
});

test("the returned function removes the guard", () => {
  const win = fakeWindow();
  const uninstall = installFileDropGuard(win as never);
  assert.equal(win.count("dragover") + win.count("drop"), 2);

  uninstall();

  assert.equal(win.count("dragover") + win.count("drop"), 0);
  assert.equal(win.fire("drop", { types: ["Files"] }).defaultPrevented, false);
});
