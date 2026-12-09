// The plugin's sidebar page is a thin launcher, the same pattern magpie-model-lab
// uses: the sandboxed Magpie page has no network (connect-src 'none'), so it
// navigates this frame to the plugin's own local service page on 127.0.0.1,
// which is a normal page that renders BOTH the live records and the settings form
// and persists plugin settings through the host (plugins.json).
(() => {
  const DEFAULT_PORT = 3479;
  const status = (text) => {
    const node = document.getElementById("status");
    if (!node) return;
    node.textContent = text;
    const spin = document.getElementById("spin");
    if (spin) spin.style.display = "none";
    if (!document.getElementById("retry")) {
      const button = document.createElement("button");
      button.id = "retry";
      button.type = "button";
      button.textContent = "重试";
      button.onclick = () => location.reload();
      node.after(button);
    }
  };
  const ready = () => new Promise((resolve) => {
    const startedAt = Date.now();
    const tick = () => {
      if (window.magpie) return resolve(window.magpie);
      if (Date.now() - startedAt > 8000) return resolve(null);
      setTimeout(tick, 60);
    };
    tick();
  });
  function bounded(promise) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000);
      Promise.resolve(promise).then(
        (value) => { clearTimeout(timer); resolve(value); },
        () => { clearTimeout(timer); resolve(null); },
      );
    });
  }
  (async () => {
    const magpie = await ready();
    if (!magpie) {
      status("未连接 Magpie，请在 Magpie 侧边栏打开「百轮折叠」。");
      return;
    }
    let port = DEFAULT_PORT;
    const theme = await bounded(magpie.ready);
    try {
      const options = await bounded(magpie.options.get());
      const configured = Number(options && options.recordPort);
      if (Number.isInteger(configured) && configured >= 1024 && configured <= 65535) port = configured;
    } catch { /* fall back to the default port */ }
    let base;
    const service = magpie && magpie.service;
    if (typeof service === "string" && service) {
      base = new URL(service, location.href);
    } else {
      base = new URL("http://127.0.0.1:" + port + "/");
    }
    if (!base.pathname.endsWith("/")) base.pathname += "/";
    // Default to the settings page; the records/logs page is one link away.
    const target = new URL("settings", base);
    if (theme && theme.dark) target.searchParams.set("theme", "dark");
    try {
      location.replace(target.href);
    } catch {
      status("无法打开页面，请确认插件服务在 127.0.0.1:" + port + " 上运行。");
    }
  })().catch(() => status("打开失败，请重试。"));
})();
