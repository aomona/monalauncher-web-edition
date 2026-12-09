(() => {
  const EXT_VERSION = '1.0.0';

  if (document.documentElement) {
    document.documentElement.dataset.monalauncherExtVersion = EXT_VERSION;
  }

  window.dispatchEvent(
    new CustomEvent('monalauncher-ext-ready', {
      detail: { version: EXT_VERSION },
    }),
  );

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        if (
          typeof browser !== 'undefined' &&
          browser.runtime &&
          typeof browser.runtime.sendMessage === 'function'
        ) {
          Promise.resolve(browser.runtime.sendMessage(payload))
            .then((res) =>
              resolve(res ?? { ok: false, error: 'Empty response from extension background' }),
            )
            .catch((err) =>
              resolve({ ok: false, error: err instanceof Error ? err.message : String(err) }),
            );
          return;
        }

        chrome.runtime.sendMessage(payload, (response) => {
          const lastErr = chrome.runtime?.lastError;
          if (lastErr) {
            resolve({ ok: false, error: lastErr.message || 'Extension runtime error' });
            return;
          }
          resolve(response ?? { ok: false, error: 'Empty response from extension background' });
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const req = event.data;
    if (!req || typeof req !== 'object' || req.__mlExt !== 'req' || typeof req.id !== 'string') {
      return;
    }

    const replyOrigin = window.location.origin;

    if (req.action === 'ping') {
      void sendRuntimeMessage({ type: 'MONALAUNCHER_PING' }).then((reply) => {
        window.postMessage(
          {
            __mlExt: 'res',
            id: req.id,
            ...reply,
          },
          replyOrigin,
        );
      });
      return;
    }

    if (req.action === 'fetch') {
      void sendRuntimeMessage({
        type: 'MONALAUNCHER_FETCH',
        url: req.url,
        method: req.method,
        headers: req.headers,
        bodyBase64: req.bodyBase64,
      }).then((reply) => {
        window.postMessage(
          {
            __mlExt: 'res',
            id: req.id,
            ...reply,
          },
          replyOrigin,
        );
      });
    }
  });
})();
