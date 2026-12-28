export const SIDEBAR_HIDDEN_SYSTEM_ITEMS_KEY = 'sidebarHiddenSystemItems';
export const SIDEBAR_ORDER_KEY = 'sidebarOrder';
export const SIDEBAR_LAYOUT_CHANGED_EVENT = 'sidebar-layout-changed';

export function isExternalSidebarItemId(id: string): boolean {
  return id.startsWith('ext-');
}

function readSidebarIds(key: string, fallback: string[]): string[] {
  const stored = localStorage.getItem(key);
  if (!stored) return fallback;

  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : fallback;
  } catch {
    return fallback;
  }
}

export function getSidebarOrder(defaultOrder: string[]): string[] {
  return readSidebarIds(SIDEBAR_ORDER_KEY, defaultOrder);
}

export function saveSidebarOrder(order: string[]) {
  localStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(order));
  window.dispatchEvent(new CustomEvent(SIDEBAR_LAYOUT_CHANGED_EVENT));
}

export function getHiddenSidebarSystemItemIds(): string[] {
  return readSidebarIds(SIDEBAR_HIDDEN_SYSTEM_ITEMS_KEY, []);
}

export function saveHiddenSidebarSystemItemIds(ids: string[]) {
  localStorage.setItem(SIDEBAR_HIDDEN_SYSTEM_ITEMS_KEY, JSON.stringify(Array.from(new Set(ids))));
  window.dispatchEvent(new CustomEvent(SIDEBAR_LAYOUT_CHANGED_EVENT));
}
