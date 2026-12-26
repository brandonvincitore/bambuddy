import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { FinishedModelPreview } from '../../components/FinishedModelPreview';
import { CoverImage } from '../../pages/PrintersPage';

vi.mock('../../components/ModelViewer', () => ({
  ModelViewer: ({ url, onReady, onUnavailable }: { url: string; onReady: () => void; onUnavailable: () => void }) =>
    <div data-testid="model" data-url={url}>
      <button onClick={onReady}>Draw</button><button onClick={onUnavailable}>No mesh</button>
    </div>,
}));

const calls: string[] = [];
const plates = [2, 4].map(index => ({ index, gcode: true, angle: true, top: true }));
const props = { id: 13, title: 'Desk lamp', thumbnailUrl: '/poster.png', onClose: vi.fn() };

beforeEach(() => {
  calls.length = 0;
  props.onClose.mockReset();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  URL.createObjectURL = vi.fn(() => 'blob:poster');
  URL.revokeObjectURL = vi.fn();
  server.use(http.get(/\/api\/v1\/(archives|library\/files)\/13\/model-preview$/, ({ request }) => {
    const url = new URL(request.url);
    calls.push(url.pathname + url.search);
    if (!url.search) return HttpResponse.json({ plates });
    return new HttpResponse('image', { headers: { 'Content-Type': 'image/png' } });
  }));
});

afterEach(() => { window.history.replaceState(null, '', '/'); });

describe('Finished model inspection', () => {
  it('keeps Home inert until opened, locks to the running plate and closes back to the job', async () => {
    render(<CoverImage url={null} archiveId={13} plateId={4} printName="Desk lamp" workspace />);
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Print preview' }));
    expect(await screen.findByTestId('model')).toHaveAttribute('data-url', '/api/v1/archives/13/model-preview?plate=4&view=model');
    expect(screen.queryByText('Plate 2')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Draw'));
    expect(screen.getByTestId('model')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('never guesses which plate is printing', async () => {
    render(<FinishedModelPreview {...props} source="archive" current />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.getByRole('img')).toHaveAttribute('src', '/poster.png');
    expect(screen.queryByTestId('model')).not.toBeInTheDocument();
    expect(screen.queryByText('Toolpath')).not.toBeInTheDocument();
  });

  it.each([{ plates: [] }, { plates: [{ index: 1, gcode: false, angle: false, top: false }] }])(
    'keeps the original Library toolpath route when the G-code has no recognized plate (%#)', async info => {
      server.use(http.get('/api/v1/library/files/13/model-preview', () => HttpResponse.json(info)));
      render(<FinishedModelPreview {...props} source="library" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Toolpath' }));
      expect(location.pathname + location.search).toEqual('/gcode-viewer?library_file=13');
    },
  );

  it('switches Library plates, falls back to the exact stills and passes that plate to the toolpath', async () => {
    render(<FinishedModelPreview {...props} source="library" />);
    expect(await screen.findByTestId('model')).toHaveAttribute('data-url', '/api/v1/library/files/13/model-preview?plate=2&view=model');
    fireEvent.click(screen.getByRole('button', { name: 'Plate 4' }));
    expect(screen.getByTestId('model')).toHaveAttribute('data-url', '/api/v1/library/files/13/model-preview?plate=4&view=model');
    fireEvent.click(screen.getByText('No mesh'));
    await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:poster'));
    fireEvent.click(screen.getByRole('button', { name: 'Top' }));
    await waitFor(() => expect(calls).toContain('/api/v1/library/files/13/model-preview?plate=4&view=top'));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:poster');
    fireEvent.click(screen.getByRole('button', { name: 'Toolpath' }));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(location.pathname + location.search).toEqual('/gcode-viewer?library_file=13&plate=4');
  });
});
