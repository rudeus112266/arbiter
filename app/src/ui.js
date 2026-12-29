import { messageOf } from './errors.js';

export const $ = (id) => document.getElementById(id);
export const show = (node, visible) => node.classList.toggle('hidden', !visible);

export function shortAddress(address) {
  return address.length > 16 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
}

/** kind: 'info' | 'ok' | 'error'. The node carries role="status", so screen
 * readers hear it, and it sits next to the button that caused it. */
export function setStatus(node, text, kind = 'info') {
  node.textContent = text;
  node.dataset.kind = kind;
}

/** Runs fn with the button disabled and relabelled; any error lands in
 * `status`. Resolves true if fn succeeded. */
export async function withBusy(button, busyLabel, status, fn) {
  if (button.disabled) return false;
  const label = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = busyLabel;
  try {
    await fn();
    return true;
  } catch (err) {
    setStatus(status, sentence(messageOf(err)), 'error');
    return false;
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    // fn may have given the button a new label; don't put the old one back.
    if (button.textContent === busyLabel) button.textContent = label;
  }
}

export function sentence(text) {
  const t = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

export async function copyText(text, status, done) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus(status, done, 'ok');
    return true;
  } catch {
    setStatus(status, 'Your browser blocked copying. Select the text and copy it yourself.', 'error');
    return false;
  }
}

export function createLog(list) {
  return (message) => {
    const li = document.createElement('li');
    li.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
    list.prepend(li);
    while (list.children.length > 200) list.lastElementChild.remove();
  };
}
