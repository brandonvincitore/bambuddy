import {
  Activity,
  AlertTriangle,
  Battery,
  DoorClosed,
  DoorOpen,
  Droplets,
  Gauge,
  Lock,
  LockOpen,
  Thermometer,
  Wind,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** Printer and storage-location sensors use the same Home Assistant device classes. */

// Home Assistant's own device_class decides the wording, so a door reads
// "Open"/"Closed" rather than the "on"/"off" the API actually carries. Classes
// absent from this map fall through to on/off, which is what HA itself shows
// for a binary_sensor with no class.
export const HA_SENSOR_BINARY_LABELS: Record<string, { on: string; off: string }> = {
  door: { on: 'open', off: 'closed' },
  garage_door: { on: 'open', off: 'closed' },
  window: { on: 'open', off: 'closed' },
  opening: { on: 'open', off: 'closed' },
  lock: { on: 'unlocked', off: 'locked' },
  motion: { on: 'detected', off: 'clear' },
  occupancy: { on: 'detected', off: 'clear' },
  presence: { on: 'detected', off: 'clear' },
  smoke: { on: 'detected', off: 'clear' },
  gas: { on: 'detected', off: 'clear' },
  moisture: { on: 'wet', off: 'dry' },
  problem: { on: 'problem', off: 'ok' },
  safety: { on: 'problem', off: 'ok' },
  running: { on: 'running', off: 'stopped' },
};

export const HA_SENSOR_ICONS: Record<string, LucideIcon> = {
  door: DoorOpen,
  garage_door: DoorOpen,
  window: DoorOpen,
  opening: DoorOpen,
  lock: LockOpen,
  temperature: Thermometer,
  humidity: Droplets,
  moisture: Droplets,
  battery: Battery,
  motion: Activity,
  occupancy: Activity,
  presence: Activity,
  smoke: AlertTriangle,
  gas: AlertTriangle,
  problem: AlertTriangle,
  safety: AlertTriangle,
  running: Wind,
};

interface IconableReading {
  device_class: string | null;
  state: string | null;
  kind: 'binary' | 'numeric';
}

interface DescribableReading extends IconableReading {
  value: number | null;
  unit: string | null;
  reachable: boolean;
}

// Printer rows show the raw value. Location cells request two decimal places for alignment.
export function describeHASensorReading(
  reading: DescribableReading,
  t: (key: string, opts?: Record<string, unknown>) => string,
  options?: { decimals?: number }
): string {
  if (!reading.reachable || reading.state === null) return t('haSensors.unavailable');
  if (reading.kind === 'numeric') {
    if (reading.value === null) return reading.state;
    const formatted = options?.decimals !== undefined ? reading.value.toFixed(options.decimals) : String(reading.value);
    return reading.unit ? `${formatted} ${reading.unit}` : formatted;
  }
  const labels = HA_SENSOR_BINARY_LABELS[reading.device_class ?? ''];
  const key = labels ? labels[reading.state === 'on' ? 'on' : 'off'] : reading.state;
  return t(`haSensors.states.${key}`, { defaultValue: key });
}

// A closed door wants the closed-door glyph — the map is keyed by class, so
// the two states that have a distinct "off" icon are special-cased here.
export function iconForHASensor(reading: IconableReading): LucideIcon {
  const deviceClass = reading.device_class ?? '';
  if (reading.state === 'off') {
    if (HA_SENSOR_ICONS[deviceClass] === DoorOpen) return DoorClosed;
    if (HA_SENSOR_ICONS[deviceClass] === LockOpen) return Lock;
  }
  return HA_SENSOR_ICONS[deviceClass] ?? (reading.kind === 'numeric' ? Gauge : Activity);
}
