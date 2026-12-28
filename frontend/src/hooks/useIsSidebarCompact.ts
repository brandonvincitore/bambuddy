import { useBreakpoint } from './useBreakpoint';

const SIDEBAR_COMPACT_BREAKPOINT = 1144;

export function useIsSidebarCompact(breakpoint = SIDEBAR_COMPACT_BREAKPOINT): boolean {
  return useBreakpoint('below', breakpoint);
}
