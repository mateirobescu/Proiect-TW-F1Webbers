// Loaded into the API process by run.js (node --import): answers "how much have
// you used so far?" over the IPC channel. The API itself does not know about it.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();

process.on('message', (message) => {
  if (message !== 'usage') return;
  const { user, system } = process.cpuUsage();
  const { active } = performance.eventLoopUtilization();
  process.send({
    cpuMs: (user + system) / 1000,
    busyMs: active,
    rssMb: process.memoryUsage().rss / 1024 ** 2,
    loopDelayP99Ms: delay.percentile(99) / 1e6,
  });
  delay.reset();
});
