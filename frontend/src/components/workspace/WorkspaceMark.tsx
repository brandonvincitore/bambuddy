// A stack of three offset layers, legible even at bottom-navigation sizes.
export function WorkspaceMark() {
  return <svg className="ws-mark" aria-hidden viewBox="0 0 32 32" fill="currentColor">
    <path d="M2.2 19.4 16 26.3l13.8-6.9v3.7L16 30 2.2 23.1z" opacity=".55"/>
    <path d="M2.2 13.6 16 20.5l13.8-6.9v3.7L16 24.2 2.2 17.3z" opacity=".8"/>
    <path fillRule="evenodd" d="M2.2 8.9 16 2l13.8 6.9v2.5L16 18.3 2.2 11.4zm6.6.9L16 6.2l7.2 3.6-7.2 3.6z"/>
  </svg>;
}
