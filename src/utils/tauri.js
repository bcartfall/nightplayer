/**
 * Tauri helpers. Everything here is only active when package.json has "isTauri": true AND the app is
 * really running inside a Tauri webview. In the web (react) build the normal browser behaviour is used.
 *
 * The Tauri webview ignores window.open(_, '_blank') / target="_blank" and may refuse
 * navigator.clipboard, so those go through the opener and clipboard-manager plugins instead.
 */

import packageInfo from '../../package.json';

export const isTauri = packageInfo.isTauri === true
  && typeof window !== 'undefined'
  && !!window.__TAURI_INTERNALS__;

const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);

/** Open a url in a new tab / window (the system browser when running in Tauri). */
export function openExternal(url) {
  if (isTauri) {
    invoke('plugin:opener|open_url', { url }).catch((err) => {
      console.error('Tauri open_url failed', err);
    });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Copy text to the clipboard. Resolves when done. */
export async function copyToClipboard(text) {
  if (isTauri) {
    try {
      await invoke('plugin:clipboard-manager|write_text', { text });
      return;
    } catch (err) {
      console.error('Tauri clipboard write failed, falling back to navigator.clipboard', err);
    }
  }
  await navigator.clipboard.writeText(text);
}

/** onClick handler for <a target="_blank"> links: in Tauri opens them externally, otherwise lets the browser do it. */
export function externalLinkClick(e, url) {
  if (!isTauri) return;
  e.preventDefault();
  e.stopPropagation();
  openExternal(url);
}
