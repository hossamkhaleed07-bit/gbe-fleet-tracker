import { describe, it, expect, vi } from "vitest";
import { chunk, deleteInBatches, DELETE_BATCH_SIZE } from "./batchDelete";

const ids = n => Array.from({ length: n }, (_, i) => `id-${i + 1}`);

describe("chunk", () => {
  it("splits into batches of the given size, last one shorter", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 200)).toEqual([]);
  });
  it("refuses a size below 1", () => {
    expect(() => chunk([1], 0)).toThrow();
  });
});

describe("deleteInBatches", () => {
  it("uses batches of 200 by default", () => {
    expect(DELETE_BATCH_SIZE).toBe(200);
  });

  it("sends 2,100 ids as 11 requests of at most 200, in order, one at a time", async () => {
    const calls = [];
    let inFlight = 0, maxInFlight = 0;
    const deleteBatch = async batch => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      calls.push(batch);
      await new Promise(r => setTimeout(r, 1));
      inFlight--;
      return {};
    };
    const all = ids(2100);
    const res = await deleteInBatches(all, deleteBatch);
    expect(calls).toHaveLength(11);
    expect(calls.every(b => b.length <= 200)).toBe(true);
    expect(calls.at(-1)).toHaveLength(100);
    expect(calls.flat()).toEqual(all);
    expect(maxInFlight).toBe(1);
    expect(res).toEqual({ deletedIds: all, remainingIds: [], error: null });
  });

  it("reports progress before the first batch and after each one", async () => {
    const onProgress = vi.fn();
    await deleteInBatches(ids(450), async () => ({}), { onProgress });
    expect(onProgress.mock.calls.map(c => c[0])).toEqual([
      { done: 0, total: 450 },
      { done: 200, total: 450 },
      { done: 400, total: 450 },
      { done: 450, total: 450 },
    ]);
  });

  it("stops at the first failed batch and says what was deleted and what remains", async () => {
    const err = { message: "boom" };
    const deleteBatch = vi.fn(async batch => (batch[0] === "id-401" ? { error: err } : {}));
    const all = ids(1000);
    const res = await deleteInBatches(all, deleteBatch);
    expect(deleteBatch).toHaveBeenCalledTimes(3); // batches 1, 2 ok; 3 fails; 4, 5 never sent
    expect(res.error).toBe(err);
    expect(res.deletedIds).toEqual(all.slice(0, 400));
    expect(res.remainingIds).toEqual(all.slice(400));
  });

  it("treats a thrown error (e.g. network) as a failed batch", async () => {
    const res = await deleteInBatches(ids(300), async batch => {
      if (batch[0] === "id-201") throw new Error("network down");
      return {};
    });
    expect(res.error.message).toBe("network down");
    expect(res.deletedIds).toHaveLength(200);
    expect(res.remainingIds).toHaveLength(100);
  });

  it("failure on the first batch deletes nothing", async () => {
    const res = await deleteInBatches(ids(50), async () => ({ error: { message: "no" } }));
    expect(res.deletedIds).toEqual([]);
    expect(res.remainingIds).toHaveLength(50);
  });

  it("sends each id once, and nothing at all for an empty list", async () => {
    const deleteBatch = vi.fn(async () => ({}));
    const res = await deleteInBatches(["a", "b", "a"], deleteBatch, { batchSize: 2 });
    expect(deleteBatch).toHaveBeenCalledTimes(1);
    expect(res.deletedIds).toEqual(["a", "b"]);
    deleteBatch.mockClear();
    expect(await deleteInBatches([], deleteBatch)).toEqual({ deletedIds: [], remainingIds: [], error: null });
    expect(deleteBatch).not.toHaveBeenCalled();
  });
});
