import assert from "node:assert/strict";
import { test } from "node:test";
import { isAppNavigation, isExternalWebUrl } from "../src/main/navigation-guard.js";

const PACKAGED = "file:///opt/Deyin/resources/app/out/renderer/index.html";
const DEV = "http://localhost:5173/";

test("a dropped file is not the app, so the window may not navigate to it", () => {
  assert.equal(isAppNavigation("file:///home/user/Pictures/photo.png", PACKAGED), false);
  assert.equal(isAppNavigation("file:///C:/Users/someone/Desktop/notes.pdf", PACKAGED), false);
  assert.equal(isAppNavigation("file:///home/user/Pictures/photo.png", DEV), false);
});

test("reloading or hash-routing within the packaged app stays allowed", () => {
  assert.equal(isAppNavigation(PACKAGED, PACKAGED), true);
  assert.equal(isAppNavigation(`${PACKAGED}#/settings`, PACKAGED), true);
  assert.equal(isAppNavigation(`${PACKAGED}?x=1`, PACKAGED), true);
});

test("a different file in the same folder is still a different page", () => {
  assert.equal(isAppNavigation("file:///opt/Deyin/resources/app/out/renderer/other.html", PACKAGED), false);
});

test("paths that differ only by URL encoding are the same page", () => {
  const spaced = "file:///C:/Program%20Files/Deyin/out/renderer/index.html";
  assert.equal(isAppNavigation("file:///C:/Program Files/Deyin/out/renderer/index.html", spaced), true);
});

test("the dev server's own origin is allowed (hot reload), other origins are not", () => {
  assert.equal(isAppNavigation("http://localhost:5173/", DEV), true);
  assert.equal(isAppNavigation("http://localhost:5173/some/route?x=1#y", DEV), true);
  assert.equal(isAppNavigation("http://localhost:5174/", DEV), false);
  assert.equal(isAppNavigation("https://example.com/", DEV), false);
  assert.equal(isAppNavigation("https://example.com/", PACKAGED), false);
});

test("unparseable targets are refused rather than let through", () => {
  assert.equal(isAppNavigation("not a url", PACKAGED), false);
  assert.equal(isAppNavigation(PACKAGED, "not a url"), false);
});

test("only web links are handed to the system browser", () => {
  assert.equal(isExternalWebUrl("https://openference.com/"), true);
  assert.equal(isExternalWebUrl("http://example.com/a"), true);
  assert.equal(isExternalWebUrl("file:///home/user/Downloads/run-me.sh"), false);
  assert.equal(isExternalWebUrl("javascript:alert(1)"), false);
  assert.equal(isExternalWebUrl("not a url"), false);
});
