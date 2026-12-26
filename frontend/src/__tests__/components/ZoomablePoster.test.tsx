import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ZoomablePoster } from '../../components/ZoomablePoster';

describe('ZoomablePoster', () => {
  it('fits each new view, supports wheel and buttons, and reports an unavailable image', () => {
    const onError = vi.fn();
    const { rerender } = render(<ZoomablePoster src="angle.png" alt="View" onError={onError} />);
    const image = screen.getByRole('img', { name: 'View' });
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    click('Zoom out');
    expect(image.style.transform).toContain('scale(1)');
    click('Zoom in');
    expect(image.style.transform).toContain('scale(1.25)');
    click('Zoom out');
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.wheel(image, { deltaY: -100 });
    expect(image.style.transform).toContain('scale(1.25)');
    click('Reset zoom');
    expect(image.style.transform).toContain('scale(1)');

    click('Zoom in');
    rerender(<ZoomablePoster src="top.png" alt="View" onError={onError} />);
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.error(image);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('pinches then pans with the remaining finger, keeping the photo inside its fitted bounds', () => {
    render(<ZoomablePoster src="angle.png" alt="View" onError={vi.fn()} />);
    const image = screen.getByRole('img');
    const viewport = image.parentElement!;
    // A square plate in a tall phone viewport has empty margins above and below.
    Object.defineProperties(viewport, { clientWidth: { value: 200 }, clientHeight: { value: 300 } });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 200, 300);
    Object.defineProperties(image, {
      naturalWidth: { value: 512 }, naturalHeight: { value: 512 },
      offsetWidth: { value: 200 }, offsetHeight: { value: 300 },
    });
    function touch(type: string, pointerId: number, clientX: number, clientY = 150) {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
      fireEvent(image, Object.assign(event, { pointerId, pointerType: 'touch' }));
    }
    touch('pointerdown', 1, 50);
    touch('pointerdown', 2, 100);
    touch('pointermove', 2, 150);
    expect(image.style.transform).toBe('translate(0px, 0px) scale(2)');
    touch('pointerup', 2, 150);
    touch('pointermove', 1, 80, 245);
    expect(image.style.transform).toBe('translate(30px, 50px) scale(2)');
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)');
  });
});
