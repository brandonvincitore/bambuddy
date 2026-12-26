import { createContext, useContext, useLayoutEffect, type Dispatch, type ReactNode, type SetStateAction } from 'react';

export interface Feed {
  id: number;
  detached: boolean;
  render: (parked: boolean) => ReactNode;
}
export const Host = createContext<Dispatch<SetStateAction<Feed | null>> | null>(null);

export function useCameraHost(id: number, enabled: boolean, render: Feed['render']) {
  const host = useContext(Host);
  const attach = enabled && host;
  useLayoutEffect(() => {
    if (attach) attach({ id, detached: false, render });
  }, [attach, id, render]);
  useLayoutEffect(() => {
    if (attach) return () => attach(prev => prev?.id === id ? { ...prev, detached: true } : prev);
  }, [attach, id]);
  return !!attach;
}
