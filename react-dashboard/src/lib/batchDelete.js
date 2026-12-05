// Deleting thousands of rows in one request fails: the ids travel in the URL
// (`?id=in.(...)`), and past a few hundred the request is refused. So ids are
// sent in batches, ONE BATCH AT A TIME (each waits for the previous one).
//
// A failed batch stops the run there: nothing after it is attempted, so the
// caller knows exactly which ids are gone (`deletedIds`) and which are still in
// the database (`remainingIds`, the failed batch included).

export const DELETE_BATCH_SIZE = 200;

export function chunk(list, size) {
  if (!(size >= 1)) throw new Error("batch size must be at least 1");
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// deleteBatch(ids) -> Promise<{ error? }>  (a thrown error counts as a failure too)
// onProgress({ done, total }) is called once before the first batch and after each
// successful one.
// Resolves to { deletedIds, remainingIds, error } (error is null when all went through).
export async function deleteInBatches(ids, deleteBatch, { batchSize = DELETE_BATCH_SIZE, onProgress } = {}) {
  const unique = [...new Set(ids)];
  const total = unique.length;
  const deletedIds = [];
  onProgress?.({ done: 0, total });
  for (const batch of chunk(unique, batchSize)) {
    let error = null;
    try {
      ({ error = null } = (await deleteBatch(batch)) || {});
    } catch (e) {
      error = e;
    }
    if (error) {
      return { deletedIds, remainingIds: unique.slice(deletedIds.length), error };
    }
    deletedIds.push(...batch);
    onProgress?.({ done: deletedIds.length, total });
  }
  return { deletedIds, remainingIds: [], error: null };
}
