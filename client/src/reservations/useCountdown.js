import { useEffect, useEffectEvent, useState } from 'react';

/**
 * Counts down from what the server said was left, so a wrong clock on the
 * device does not matter. It only shows time: at zero it calls `onEnd`, and the
 * server says what really happened.
 *
 * @param {{ secondsLeft: number | null }} source A new object starts the count again.
 * @param {() => void} onEnd
 * @returns {number} Whole seconds left.
 */
export function useCountdown(source, onEnd) {
  const [left, setLeft] = useState(source.secondsLeft ?? 0);
  const finish = useEffectEvent(onEnd);

  useEffect(() => {
    if (source.secondsLeft === null) return undefined;
    const end = Date.now() + source.secondsLeft * 1000;
    // Reads the clock on every tick: a sleeping or hidden tab skips ticks.
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(seconds);
      if (seconds > 0) return;
      clearInterval(timer);
      finish();
    };
    const timer = setInterval(tick, 250);
    tick();
    return () => clearInterval(timer);
  }, [source]);

  return left;
}
