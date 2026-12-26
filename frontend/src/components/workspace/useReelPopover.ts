import { useId, useLayoutEffect, useRef, type RefObject } from 'react';

// Keep horizontal navigation independent of document scroll. Closing a
// card should leave the strip where the user put it, even with several AMSs.
export function revealReel(list: HTMLDivElement | null, selector: string) {
  const reel = list?.querySelector<HTMLButtonElement>('.ws-bay-slots ' + selector);
  if (!list || !reel) return;
  if (list.scrollWidth > list.clientWidth) {
    const bounds = list.getBoundingClientRect();
    const { left, right } = reel.getBoundingClientRect();
    if (left < bounds.left || right > bounds.right) {
      list.scrollLeft += (left + right - bounds.left - bounds.right) / 2;
    }
  }
  return reel;
}

// The card lives beside the horizontally scrollable strip, so the strip
// can't clip it and displaying it doesn't change the grid's row height.
export function useReelPopover(strip: RefObject<HTMLDivElement | null>, selected: number | undefined,
  select: (id: number | undefined) => void) {
  const id = useId();
  const card = useRef<HTMLDivElement>(null);

  function close() {
    strip.current?.querySelector<HTMLButtonElement>('.ws-bay-slots [aria-expanded=true]')?.focus({ preventScroll: true });
    select(undefined);
  }

  useLayoutEffect(() => {
    const list = strip.current;
    const popup = card.current;
    const parent = popup?.parentElement;
    const reel = revealReel(list, '[aria-expanded=true]');
    if (!list || !popup || !parent || !reel) return;

    const headings = list.querySelectorAll('.ws-bay-heading > :not(dialog)');
    const position = () => {
      const bounds = parent.getBoundingClientRect();
      const slot = reel.getBoundingClientRect();
      const center = slot.left + slot.width / 2;
      if (center < bounds.left || center > bounds.right) {
        select(undefined);
        return;
      }
      // Measure layout sizes, independent of the press and reveal animations.
      const width = popup.offsetWidth;
      const height = popup.offsetHeight;
      const left = Math.max(bounds.left + 6, Math.min(center - width / 2, bounds.right - width - 6));
      const below = slot.top < height + 16 && window.innerHeight - slot.bottom > slot.top;
      const top = below ? slot.bottom + 9 : slot.top - height - 9;
      popup.style.left = Math.round(left - bounds.left) + 'px';
      popup.style.top = Math.round(top - bounds.top) + 'px';
      popup.style.setProperty('--reel-x', Math.round(center - left) + 'px');
      popup.dataset.side = below ? 'below' : 'above';

      // Keep an occluded label or sensor from becoming a sliver of a tap
      // target. Visibility preserves its space and the rest of the row.
      for (const heading of headings) {
        const box = heading.getBoundingClientRect();
        heading.toggleAttribute('data-covered', box.right > left && box.left < left + width &&
          box.bottom > top && box.top < top + height);
      }
    };
    const dismiss = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || popup.contains(target)) return;
      // Let another spool receive the very same tap, without closing and
      // scrolling the strip back to the feeding slot between presses.
      if (list.contains(target) && target.closest('.ws-bay-slots button')) return;
      select(undefined);
    };
    position();
    const observer = new ResizeObserver(position);
    for (const node of [parent, list, reel, popup]) observer.observe(node);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
    return () => {
      observer.disconnect();
      for (const heading of headings) heading.removeAttribute('data-covered');
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss, true);
    };
  }, [selected, select, strip]);
  return { id, card, close };
}
