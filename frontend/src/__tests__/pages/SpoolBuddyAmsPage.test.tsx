// Render the actual AMS page and slot picker. Stub the dialogs they launch.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, Outlet } from 'react-router-dom';
import { ToastProvider } from '../../contexts/ToastContext';
import { SpoolBuddyAmsPage } from '../../pages/spoolbuddy/SpoolBuddyAmsPage';

// The kiosk runs signed in; these tests render it without the auth provider.
vi.mock('../../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/AuthContext')>();
  return { ...actual, useAuth: () => ({ hasPermission: () => true }) };
});

// Capture every props payload that AssignSpoolModal receives so tests can
// inspect spoolmanEnabled threading. Render nothing — we don't need to render
// the modal contents; we only verify the parent wires the prop correctly.
const assignSpoolModalCalls: Array<Record<string, unknown>> = [];
vi.mock('../../components/AssignSpoolModal', () => ({
  AssignSpoolModal: (props: Record<string, unknown>) => {
    if (props.isOpen) assignSpoolModalCalls.push({ ...props });
    return null;
  },
}));

vi.mock('../../components/LinkSpoolModal', () => ({
  LinkSpoolModal: () => null,
}));

vi.mock('../../components/ConfigureAmsSlotModal', () => ({
  ConfigureAmsSlotModal: () => null,
}));

// Tracks whether each mocked endpoint was actually called — used by P13-6a.
const apiCallCounts: Record<string, number> = {};
function counter(name: string) {
  return () => {
    apiCallCounts[name] = (apiCallCounts[name] ?? 0) + 1;
    return Promise.resolve(apiResponses[name]);
  };
}

let apiResponses: Record<string, unknown> = {};
let spoolmanStatusValue: { enabled: boolean; connected: boolean } = { enabled: false, connected: false };

vi.mock('../../api/client', () => ({
  api: new Proxy({} as Record<string, unknown>, {
    get: (_t, p: string) => {
      if (p === 'getSpoolmanStatus') return () => Promise.resolve(spoolmanStatusValue);
      if (p === 'unlinkSpool') return apiResponses.unlinkSpool ?? (() => Promise.resolve({ success: true }));
      if (p in apiResponses) {
        // Most endpoints just return the canned response.
        if (typeof apiResponses[p] === 'function') return apiResponses[p];
        return counter(p);
      }
      // Default to no-op resolved promise so unrelated calls don't crash.
      return () => Promise.resolve(null);
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
      const text = typeof fallback === 'string' ? fallback : key;
      const values = typeof fallback === 'object' ? fallback : options;
      return text.replace(/\{\{(\w+)\}\}/g, (m, name) => (values && name in values ? String(values[name]) : m));
    },
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

const mockShowToast = vi.fn();
vi.mock('../../contexts/ToastContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/ToastContext')>();
  return { ...actual, useToast: () => ({ showToast: mockShowToast }) };
});

const baseOutletContext = {
  selectedPrinterId: 1,
  setSelectedPrinterId: vi.fn(),
  sbState: {
    weight: null,
    weightStable: false,
    rawAdc: null,
    matchedSpool: null,
    unknownTagUid: null,
    unknownTrayUuid: null,
    deviceOnline: true,
    deviceId: 'dev-1',
  },
  setAlert: vi.fn(),
  displayBrightness: 100,
  setDisplayBrightness: vi.fn(),
  displayBlankTimeout: 0,
  setDisplayBlankTimeout: vi.fn(),
};

let lastQueryClient: QueryClient | null = null;

function renderPage(assignments?: unknown) {
  function Wrapper() {
    return <Outlet context={baseOutletContext} />;
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  if (assignments !== undefined) qc.setQueryData(['spool-assignments', 1], assignments);
  lastQueryClient = qc;
  return render(
    <ToastProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/spoolbuddy/ams']}>
          <Routes>
            <Route element={<Wrapper />}>
              <Route path="spoolbuddy/ams" element={<SpoolBuddyAmsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>,
  );
}

function buildPrinterStatus() {
  const empty = { tray_type: '' };
  const blDefault = {
    tray_type: 'PLA',
    tray_sub_brands: 'PLA Basic',
    tray_color: 'FF0000FF',
    tray_uuid: '11223344556677880011223344556677',
    tag_uid: 'AABBCC1122334400',
    tray_info_idx: 'GFL05',
    remain: 80,
    cali_idx: 5,
  };
  return {
    connected: true,
    state: 'IDLE',
    ams: [{
      id: 0, humidity: 30, temp: 25,
      tray: [
        { id: 0, ...blDefault },
        { id: 1, ...empty },
        { id: 2, ...empty },
        { id: 3, ...empty },
      ],
    }],
    vt_tray: [],
    tray_now: 255,
    active_extruder: 0,
  };
}

function setupDefaultApiResponses() {
  apiResponses = {
    getPrinterStatus: buildPrinterStatus(),
    getPrinter: { id: 1, name: 'Test', serial_number: 'SN1', nozzle_count: 1 },
    getSlotPresets: {},
    getSettings: {},
    getLinkedSpools: { linked: {} },
    getAssignments: [],
    getSpoolmanSlotAssignments: [],
    getSpoolmanInventorySpools: [],
    unlinkSpool: vi.fn().mockResolvedValue({ success: true, message: 'unlinked' }),
  };
}

async function findAmsSlot(slotNumber: number): Promise<HTMLElement> {
  const slots = await screen.findAllByTestId('ams-slot');
  return slots[slotNumber - 1];
}

beforeEach(() => {
  assignSpoolModalCalls.length = 0;
  Object.keys(apiCallCounts).forEach(k => delete apiCallCounts[k]);
  setupDefaultApiResponses();
  spoolmanStatusValue = { enabled: false, connected: false };
  vi.clearAllMocks();
});

describe('SpoolBuddyAmsPage Phase 13', () => {
  describe('fill levels by inventory mode (#3430)', () => {
    // Slot 1 (tray 0) reports 80 %; a built-in row for it says 10 % is left.
    async function slotOneWidths() {
      apiResponses.getAssignments = [
        { id: 1, spool_id: 2, printer_id: 1, ams_id: 0, tray_id: 0, spool: { label_weight: 1000, weight_used: 900 } },
      ];
      renderPage();
      const slot = await findAmsSlot(1);
      await waitFor(() => expect(apiCallCounts.getAssignments).toBeGreaterThan(0));
      await new Promise((r) => setTimeout(r, 30));
      return [...slot.querySelectorAll<HTMLElement>('[style*="width"]')].map((el) => el.style.width);
    }

    it('built-in mode fills the slot from its assignment', async () => {
      expect(await slotOneWidths()).toContain('10%');
    });

    it('Spoolman mode, even while Spoolman is down, ignores a kept built-in row', async () => {
      spoolmanStatusValue = { enabled: true, connected: false };
      expect(await slotOneWidths()).toContain('80%');
    });
  });

  it('opens the local assignment dialog for an empty slot with search autofocus disabled (#3093)', async () => {
    renderPage();

    fireEvent.click(await findAmsSlot(2));
    fireEvent.click(await screen.findByText('Track a spool from your inventory'));

    await waitFor(() => {
      expect(assignSpoolModalCalls.at(-1)).toMatchObject({
        spoolmanEnabled: false,
        autoFocusSearch: false,
      });
    });
  });

  describe('P13-5 — unlinkSpoolMutation invalidates all 5 dependent query keys', () => {
    it('invalidates linked-spools, unlinked-spools, spoolman-slot-assignments (all printers too, by prefix), spoolman-inventory-spools', async () => {
      spoolmanStatusValue = { enabled: true, connected: true };
      // BL slot 0 has tray_uuid that maps to a linked spool — so the unlink
      // button is reachable in the picker.
      apiResponses.getLinkedSpools = {
        linked: {
          '11223344556677880011223344556677': {
            id: 42,
            material: 'PLA',
            color_name: 'Red',
            rgba: 'FF0000FF',
            remaining_weight: 800,
            filament_weight: 1000,
          },
        },
      };
      const unlinkResolve = vi.fn().mockResolvedValue({ success: true, message: 'unlinked' });
      apiResponses.unlinkSpool = unlinkResolve;

      renderPage();
      const qc = lastQueryClient!;
      const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

      const slot1 = await findAmsSlot(1);
      fireEvent.click(slot1);

      const unlinkBtn = await screen.findByText('Remove Spoolman link from this slot');
      fireEvent.click(unlinkBtn);

      // After mutation resolves, all 5 expected keys must be invalidated.
      await waitFor(() => {
        const invalidatedKeys = invalidateSpy.mock.calls
          .map(c => (c[0] as { queryKey?: readonly unknown[] })?.queryKey?.[0])
          .filter(Boolean);
        expect(invalidatedKeys).toEqual(expect.arrayContaining([
          'linked-spools',
          'unlinked-spools',
          'spoolman-slot-assignments',
          'spoolman-inventory-spools',
        ]));
      });
      expect(unlinkResolve).toHaveBeenCalledWith(42);
    });
  });

  describe('P13-6a — Spoolman queries fire when spoolmanEnabled', () => {
    it('fetches the all-printers spoolman-slot-assignments and spoolman-inventory-spools when spoolman is enabled', async () => {
      spoolmanStatusValue = { enabled: true, connected: true };
      renderPage();

      // Wait for the page to settle and queries to fire
      await findAmsSlot(1);
      await waitFor(() => {
        expect(apiCallCounts.getSpoolmanSlotAssignments ?? 0).toBeGreaterThan(0);
        expect(apiCallCounts.getSpoolmanInventorySpools ?? 0).toBeGreaterThan(0);
      });
    });

    it('does NOT fetch spoolman queries when spoolman is disabled', async () => {
      spoolmanStatusValue = { enabled: false, connected: false };
      renderPage();

      await findAmsSlot(1);
      // Wait an extra tick for any pending queries that might fire
      await new Promise(r => setTimeout(r, 100));
      expect(apiCallCounts.getSpoolmanSlotAssignments ?? 0).toBe(0);
      expect(apiCallCounts.getSpoolmanInventorySpools ?? 0).toBe(0);
    });
  });

  describe('P13-6c — SlotActionPicker Link button hidden when slot has SpoolmanSlotAssignment', () => {
    it('hides Link button when this slot has a SpoolmanSlotAssignment but no tag-link', async () => {
      spoolmanStatusValue = { enabled: true, connected: true };
      // Slot 1 (tray_id=1) is empty per default — assign a Spoolman spool to it.
      apiResponses.getSpoolmanSlotAssignments = [
        { printer_id: 1, ams_id: 0, tray_id: 1, spoolman_spool_id: 42 },
      ];
      apiResponses.getSpoolmanInventorySpools = [
        { id: 42, material: 'PLA', label_weight: 1000, weight_used: 200 },
      ];
      // Empty linked-spools so there's no tag-link path competing
      apiResponses.getLinkedSpools = { linked: {} };

      renderPage();

      // Click slot 2 (tray_id=1, second slot) — has SpoolmanSlotAssignment but no tag link.
      const slot2 = await findAmsSlot(2);
      fireEvent.click(slot2);

      // Configure button is always visible
      await screen.findByText('Set filament preset, K-profile, and color');
      // The Link-to-Spoolman action ("Link a Spoolman spool to this slot") must NOT show
      expect(screen.queryByText('Link a Spoolman spool to this slot')).not.toBeInTheDocument();
    });

    it('shows Link button when slot has no SpoolmanSlotAssignment AND no tag-link', async () => {
      spoolmanStatusValue = { enabled: true, connected: true };
      // No slot assignments, no linked spools — slot is truly empty
      apiResponses.getSpoolmanSlotAssignments = [];
      apiResponses.getSpoolmanInventorySpools = [];
      apiResponses.getLinkedSpools = { linked: {} };

      renderPage();

      // Click slot 2 (empty)
      const slot2 = await findAmsSlot(2);
      fireEvent.click(slot2);

      // Link button SHOULD appear in this case
      await screen.findByText('Link a Spoolman spool to this slot');
      expect(screen.queryByText('Track a spool from your inventory')).not.toBeInTheDocument();
    });
  });
});

describe('SpoolBuddyAmsPage slot behavior', () => {
  it('hides Assign and Unassign actions when clicking a BL-RFID slot in local mode', async () => {
    spoolmanStatusValue = { enabled: false, connected: false };
    // Slot 0 is BL-RFID by default (buildPrinterStatus blDefault has 32-hex tray_uuid)
    renderPage();

    const blSlot = await findAmsSlot(1);
    fireEvent.click(blSlot);

    // Configure must remain — it's a legitimate operation on BL-RFID slots.
    await screen.findByText('Set filament preset, K-profile, and color');

    // Both Assign and Unassign descriptions must be absent.
    expect(screen.queryByText('Track a spool from your inventory')).toBeNull();
    expect(screen.queryByText('Remove inventory spool from this slot')).toBeNull();
  });

  describe('external inputs', () => {
    function externalCard(label: string) {
      return screen.getByText(label).closest('div.cursor-pointer');
    }

    it.each([
      { nozzleCount: 1, labels: ['Ext'] },
      { nozzleCount: 2, labels: ['Ext-L', 'Ext-R'] },
    ])('clears the active external input on idle with $nozzleCount nozzle(s)', async ({ nozzleCount, labels }) => {
      apiResponses.getPrinter = { id: 1, serial_number: 'SN1', nozzle_count: nozzleCount };
      const trays = labels.map((_, index) => ({ id: 254 + index, tray_type: 'PLA', remain: -1 }));
      const status = { ...buildPrinterStatus(), vt_tray: trays, tray_now: 254, active_extruder: 0 };
      apiResponses.getPrinterStatus = status;
      renderPage();

      // Updates arrive through the same status query the page observes.
      async function updateStatus(update: Partial<typeof status>) {
        await act(async () => {
          lastQueryClient!.setQueryData(['printerStatus', 1], { ...status, ...update });
        });
      }

      const right = labels.at(-1)!;
      await waitFor(() => expect(externalCard(right)).toHaveClass('ring-bambu-green'));
      if (nozzleCount === 2) {
        expect(externalCard('Ext-L')).not.toHaveClass('ring-bambu-green');
        await updateStatus({ active_extruder: 1 });
        await waitFor(() => expect(externalCard('Ext-L')).toHaveClass('ring-bambu-green'));
        expect(externalCard('Ext-R')).not.toHaveClass('ring-bambu-green');
      }

      await updateStatus({ tray_now: 0 });
      await waitFor(() => expect(screen.getAllByTestId('ams-slot')[0]).toHaveAttribute('aria-pressed', 'true'));
      for (const label of labels) expect(externalCard(label)).not.toHaveClass('ring-bambu-green');

      await updateStatus({ tray_now: 254 });
      await waitFor(() => expect(externalCard(right)).toHaveClass('ring-bambu-green'));

      await updateStatus({ tray_now: 255 });
      await waitFor(() => {
        for (const label of labels) expect(externalCard(label)).not.toHaveClass('ring-bambu-green');
      });

      await updateStatus({
        tray_now: undefined,
        vt_tray: trays.map((tray) => ({ ...tray, tray_type: 'PETG' })),
      });
      await waitFor(() => expect(externalCard(right)).toHaveTextContent('PETG'));
      for (const label of labels) expect(externalCard(label)).not.toHaveClass('ring-bambu-green');
    });

    it.each([
      { remain: -1, used: null, rfid: false, expected: undefined },
      { remain: null, used: null, rfid: false, expected: undefined },
      { remain: 0, used: null, rfid: false, expected: '0%' },
      { remain: 50, used: null, rfid: false, expected: '50%' },
      { remain: -1, used: 200, rfid: false, expected: '80%' },
      { remain: 50, used: 1000, rfid: false, expected: '0%' },
      { remain: 50, used: 1000, rfid: true, expected: '50%' },
    ])('renders external fill $expected for remain=$remain, used=$used, RFID=$rfid', async ({ remain, used, rfid, expected }) => {
      apiResponses.getPrinterStatus = {
        ...buildPrinterStatus(),
        vt_tray: [{ id: 254, tray_type: 'PETG', remain, tray_uuid: rfid ? '11223344556677880011223344556677' : null }],
      };
      apiResponses.getAssignments = used === null ? [] : [
        { printer_id: 1, ams_id: 255, tray_id: 0, spool: { label_weight: 1000, weight_used: used } },
      ];
      renderPage(apiResponses.getAssignments);

      expect(await screen.findByText('Ext')).toBeInTheDocument();
      expect(externalCard('Ext')?.querySelector<HTMLElement>('[style*="height"]')?.style.height).toBe(expected);
    });

    it('uses a slot-only Spoolman assignment before reported external fill', async () => {
      spoolmanStatusValue = { enabled: true, connected: true };
      apiResponses.getPrinterStatus = {
        ...buildPrinterStatus(),
        vt_tray: [{ id: 254, tray_type: 'PETG', remain: 50 }],
      };
      apiResponses.getSpoolmanSlotAssignments = [{ printer_id: 1, ams_id: 255, tray_id: 0, spoolman_spool_id: 42 }];
      apiResponses.getSpoolmanInventorySpools = [{ id: 42, label_weight: 1000, weight_used: 250 }];
      renderPage();

      await waitFor(() => {
        expect(externalCard('Ext')?.querySelector<HTMLElement>('[style*="height"]')?.style.height).toBe('75%');
      });
    });
  });

  describe('the H3C (AMS 3H unit 32, per-hotend external inputs)', () => {
    function h3cStatus(trayNow: number) {
      return {
        connected: true,
        state: 'IDLE',
        ams: [{
          id: 32, ams_type: 6, module_type: 'n10a', humidity: 33, temp: 25,
          tray: Array.from({ length: 9 }, (_, k) => ({ id: k, tray_type: 'PLA', tray_color: 'DE4343FF', remain: -1 })),
        }],
        vt_tray: Array.from({ length: 9 }, (_, k) => ({ id: 247 + k, tray_type: k === 3 ? 'PETG' : '' })),
        tray_now: trayNow,
        active_extruder: 0,
      };
    }

    it('rings the slot tray_now names as 28 + slot', async () => {
      apiResponses.getPrinterStatus = h3cStatus(34);
      renderPage();

      const slots = await screen.findAllByTestId('ams-slot');
      expect(slots).toHaveLength(9);
      expect(slots[6]).toHaveAttribute('aria-pressed', 'true');
      expect(slots.filter((slot) => slot.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    });

    it('names a slot "AMS 3H Slot n" and the external inputs Ext-n', async () => {
      apiResponses.getPrinterStatus = h3cStatus(255);
      renderPage();

      fireEvent.click(await findAmsSlot(7));
      expect(await screen.findByRole('heading', { name: 'AMS 3H Slot 7' })).toBeInTheDocument();
      // Input 250 feeds hotend 5: Ext-6. No Ext-L / Ext-R on a single-extruder rack printer.
      for (let n = 1; n <= 9; n++) expect(screen.getByText(`Ext-${n}`)).toBeInTheDocument();
      expect(screen.queryByText('Ext-L')).not.toBeInTheDocument();
    });

    it('shows the name the user gave an external input in place of Ext-n (#3874)', async () => {
      apiResponses.getPrinterStatus = h3cStatus(255);
      apiResponses.getExternalSlots = { 250: { name: 'Dryer', link: 'http://dryer.local/' } };
      renderPage();

      expect(await screen.findByText('Dryer')).toBeInTheDocument();
      // Input 250 is Ext-6; the others keep their labels.
      expect(screen.queryByText('Ext-6')).not.toBeInTheDocument();
      expect(screen.getByText('Ext-5')).toBeInTheDocument();
    });
  });
});
