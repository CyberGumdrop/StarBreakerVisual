import assert from "node:assert/strict";
import { test } from "node:test";
import { PreviewCache } from "./preview-cache.ts";

test("keeps recent previews within the byte limit", () => {
  const cache = new PreviewCache(10, 4);
  const stock = new ArrayBuffer(4);
  cache.set("stock", stock);
  cache.set("old paint", new ArrayBuffer(4));
  assert.equal(cache.get("stock"), stock);
  cache.set("new paint", new ArrayBuffer(6));
  assert.equal(cache.get("old paint"), undefined);
  assert.equal(cache.get("stock"), stock);
  cache.set("large preview", new ArrayBuffer(11));
  assert.equal(cache.get("large preview"), undefined);
  assert.equal(cache.get("stock"), stock);
});

test("counts replacements once and limits the number of entries", () => {
  const cache = new PreviewCache(10, 2);
  const paint = new ArrayBuffer(4);
  cache.set("paint", new ArrayBuffer(10));
  cache.set("paint", paint);
  cache.set("stock", new ArrayBuffer(4));
  assert.equal(cache.get("paint"), paint);
  cache.set("another", new ArrayBuffer(1));
  assert.equal(cache.get("stock"), undefined);
  assert.equal(cache.get("paint"), paint);
});
