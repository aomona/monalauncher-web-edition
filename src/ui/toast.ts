/**
 * Quiet monochrome bottom-right toast notifications with smooth ease-out enter/exit.
 */

let containerEl: HTMLElement | null = null;

function ensureContainer(): HTMLElement {
  if (containerEl && containerEl.isConnected) {
    return containerEl;
  }
  const el = document.createElement('div');
  el.className = 'ml-toast-region';
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  document.body.appendChild(el);
  containerEl = el;
  return el;
}

export function showToast(message: string, durationMs = 2200): void {
  if (typeof document === 'undefined' || !message.trim()) return;
  const region = ensureContainer();

  // Keep at most 2 stacked toasts to avoid clutter
  while (region.childElementCount >= 2 && region.firstElementChild) {
    region.removeChild(region.firstElementChild);
  }

  const toast = document.createElement('div');
  toast.className = 'ml-toast';
  toast.textContent = message;
  region.appendChild(toast);

  // Trigger enter transition
  window.requestAnimationFrame(() => {
    toast.classList.add('is-visible');
  });

  window.setTimeout(() => {
    toast.classList.remove('is-visible');
    window.setTimeout(() => {
      toast.remove();
    }, 220);
  }, Math.max(1200, durationMs));
}
