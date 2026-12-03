// Scheduling only: callers retain batch boundaries, input construction and
// within-batch review order. No pipeline opts in by default.
export async function orderedBatches(items, concurrency, work, onComplete = async () => {}, onFailure) {
  if (!Array.isArray(items) || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 2) throw Error('Invalid batch concurrency');
  const results = Array(items.length); let next = 0, completed = 0, failure;
  let notifications = Promise.resolve();
  const assertOpen = () => { if (failure) throw failure; };
  const worker = async () => {
    while (!failure) {
      const index = next++; if (index >= items.length) return;
      try {
        const result = await work(items[index], index, { assertOpen });
        results[index] = result;
        const count = ++completed;
        notifications = notifications.then(() => onComplete(count, items.length, index, result));
        await notifications;
      } catch (error) {
        if (!failure) {
          failure = error;
          onFailure?.(error);
        }
      }
    }
  };
  // Drain work that already started; do not abort a paid request because a
  // different batch failed. Each later model stage/repair checks assertOpen.
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failure) throw failure;
  return results;
}
