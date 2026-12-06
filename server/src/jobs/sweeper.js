/**
 * Runs `sweep` again and again, waiting `intervalSeconds` after each run, so
 * runs never overlap. It only tidies up: every write checks the time itself,
 * so nothing breaks while it is stopped (D4).
 *
 * @param {{ sweep: () => Promise<unknown>, intervalSeconds: number, logger: { error: Function } }} options
 * @returns {() => Promise<void>} Stops it and waits for a run in progress.
 */
export function startSweeper({ sweep, intervalSeconds, logger }) {
  let timer;
  let running = Promise.resolve();
  let stopped = false;

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      running = sweep()
        .catch((error) => logger.error({ job: 'sweeper', error: error.message }))
        .then(schedule);
    }, intervalSeconds * 1000);
  }
  schedule();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
