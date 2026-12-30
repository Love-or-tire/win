chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'UPBRAIN_HTTP') return false;
  const controller = new AbortController();
  const timeout = Math.max(1000, Number(msg.timeout || 35000));
  const timer = setTimeout(() => controller.abort(), timeout);

  fetch(msg.url, {
    method: msg.method || 'GET',
    headers: msg.body ? { 'Content-Type': 'application/json' } : {},
    body: msg.body || undefined,
    signal: controller.signal,
  })
    .then(async (res) => {
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Phản hồi không phải JSON');
      }
      sendResponse({ ok: true, status: res.status, data });
    })
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err && err.name === 'AbortError' ? 'Quá thời gian chờ tool cục bộ' : (err && err.message) || String(err),
      });
    })
    .finally(() => clearTimeout(timer));

  return true;
});
