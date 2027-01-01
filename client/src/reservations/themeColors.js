import { useEffect, useState } from 'react';

const read = (names) => {
  const styles = getComputedStyle(document.documentElement);
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  // Drawn and read back, because our tokens are `oklch()` and others may only know RGB.
  const rgb = (token) => {
    context.fillStyle = styles.getPropertyValue(`--${token}`);
    context.fillRect(0, 0, 1, 1);
    return `rgb(${context.getImageData(0, 0, 1, 1).data.slice(0, 3).join(', ')})`;
  };
  return Object.fromEntries(names.map((name) => [name, rgb(name)]));
};

/**
 * Design tokens as RGB, for a form of somebody else that our CSS cannot reach.
 * Follows the theme switch.
 *
 * @param {string[]} names Without `--`. Must be a constant.
 * @returns {Record<string, string>}
 */
export function useThemeColors(names) {
  const [colors, setColors] = useState(() => read(names));
  useEffect(() => {
    const observer = new MutationObserver(() => setColors(read(names)));
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [names]);
  return colors;
}
