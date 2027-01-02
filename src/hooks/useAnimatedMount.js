import { useEffect, useState } from 'react';

/**
 * Keeps an overlay mounted during its CSS exit transition while triggering
 * enter transitions cleanly on the next animation frame.
 */
export function useAnimatedMount(open, exitMs = 200) {
  const [mounted, setMounted] = useState(Boolean(open));
  const [visible, setVisible] = useState(Boolean(open));

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let timer = 0;

    if (open) {
      setMounted(true);
      if (typeof requestAnimationFrame === 'function') {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => setVisible(true));
        });
      } else {
        setVisible(true);
      }
    } else {
      setVisible(false);
      timer = window.setTimeout(() => setMounted(false), exitMs);
    }

    return () => {
      if (raf1 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (timer) window.clearTimeout(timer);
    };
  }, [open, exitMs]);

  return { mounted, visible };
}
