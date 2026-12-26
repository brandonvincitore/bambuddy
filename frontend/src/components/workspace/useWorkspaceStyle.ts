import { useState } from 'react';

export const styles = ['focus', 'studio'] as const;
export type WorkspaceStyle = typeof styles[number];

function readStyle(key: string): WorkspaceStyle {
  try {
    return localStorage.getItem(key) === 'studio' ? 'studio' : 'focus';
  } catch {
    return 'focus';
  }
}

// The layout and color mode remain independent. Switching styles is reversible
// without changing the phone or desktop panel arrangement or server settings.
export function useWorkspaceStyle(preferenceKey: string) {
  const key = preferenceKey + ':style';
  const [choice, setChoice] = useState(() => ({ key, style: readStyle(key) }));
  const style = choice.key === key ? choice.style : readStyle(key);
  const setStyle = (style: WorkspaceStyle) => {
    setChoice({ key, style });
    try { localStorage.setItem(key, style); } catch { /* Session only. */ }
  };
  return { style, setStyle };
}
