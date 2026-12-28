import { useBreakpoint } from './useBreakpoint';

const MOBILE_BREAKPOINT = 768;

export function useIsMobile(): boolean {
  return useBreakpoint('below', MOBILE_BREAKPOINT);
}
