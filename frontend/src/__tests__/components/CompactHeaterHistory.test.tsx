import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../utils';
import { api } from '../../api/client';
import { CompactHeaterHistory } from '../../components/workspace/CompactHeaterHistory';

vi.mock('../../api/client', () => ({
  api: {
    getPrinterSensorHistory: vi.fn(),
    getSettings: vi.fn().mockResolvedValue({}),
    getUiSettings: vi.fn().mockResolvedValue({}),
  },
}));

const history = vi.mocked(api.getPrinterSensorHistory);
const expand = vi.fn();

function mount() {
  render(<CompactHeaterHistory printerId={1} kinds={['nozzle', 'bed']} kind="nozzle"
    current={210} target={220} expand={expand} />);
}

describe('CompactHeaterHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const reading = (minutes: number, value: number, target: number) => ({
      recorded_at: new Date(Date.now() - minutes * 60_000).toISOString(), value, target,
    });
    history.mockResolvedValue({
      printer_id: 1,
      series: [{
        sensor_kind: 'nozzle', min_value: 25, max_value: 207, avg_value: 110,
        data: [reading(30, 25, 0), reading(29, 26, 0), reading(2, 198.3, 200), reading(1, 207, 215)],
      }],
    });
  });

  it('keeps outages blank and steps through recorded values, setpoints and the live reading', async () => {
    mount();
    const chart = await screen.findByRole('slider');
    expect(chart.querySelectorAll('svg g')).toHaveLength(2);
    expect(chart).toHaveAttribute('aria-valuetext', 'Now, 210°C, Target 220°C');
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(chart).toHaveAttribute('aria-valuetext', '30m ago, 25°C');
    fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(screen.getByText('26°C')).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(chart).toHaveAttribute('aria-valuetext', '2m ago, 198.3°C, Target 200°C');
    fireEvent.keyDown(chart, { key: 'End' });
    expect(chart).toHaveAttribute('aria-valuetext', 'Now, 210°C, Target 220°C');
    fireEvent.click(screen.getByRole('button', { name: 'View heater history' }));
    expect(expand).toHaveBeenCalledOnce();
  });

  it('windows the same one-hour request for 15m and queries six hours only when selected', async () => {
    mount();
    const chart = await screen.findByRole('slider');
    expect(history).toHaveBeenCalledWith(1, 1, ['nozzle', 'bed']);
    fireEvent.click(screen.getByRole('button', { name: '15m' }));
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(chart).toHaveAttribute('aria-valuetext', '2m ago, 198.3°C, Target 200°C');
    expect(history).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '6h' }));
    await waitFor(() => expect(history).toHaveBeenCalledWith(1, 6, ['nozzle', 'bed']));
    expect(await screen.findByRole('slider')).toHaveAttribute('aria-valuetext', 'Now, 210°C, Target 220°C');
  });

  it('previews the nearest recorded point under a mouse or touch and restores live data on exit', async () => {
    mount();
    const chart = await screen.findByRole('slider');
    chart.getBoundingClientRect = () => new DOMRect(0, 0, 240, 100);
    chart.setPointerCapture = vi.fn();
    // jsdom lacks PointerEvent, so supply the pointer fields on a bubbling mouse event.
    const pointer = (type: string, pointerType: string, clientX = 0) =>
      fireEvent(chart, Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerId: 1, pointerType }));
    pointer('pointermove', 'mouse', 120);
    expect(screen.getByText('25°C')).toBeInTheDocument();
    pointer('pointerout', 'mouse');
    expect(screen.getByText('210°C')).toBeInTheDocument();
    pointer('pointerdown', 'touch', 232);
    expect(screen.getByText('198.3°C')).toBeInTheDocument();
    pointer('pointercancel', 'touch');
    expect(screen.getByText('210°C')).toBeInTheDocument();
  });

  it('keeps the live temperature and full history accessible when the selected period is empty', async () => {
    history.mockResolvedValue({ printer_id: 1, series: [] });
    mount();
    expect(await screen.findByText('No data recorded yet')).toBeInTheDocument();
    expect(screen.getByText('210°C')).toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View heater history' })).toBeEnabled();
  });
});
