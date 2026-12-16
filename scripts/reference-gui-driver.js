// Injected only in the no-publish hosted preflight. DOM clicks are the only
// path to choosing consent and downloading; native IPC below only reads status.
(() => {
  if (window.__hatecutReferenceGuiActive) return;
  window.__hatecutReferenceGuiActive = true;
  const inv = (...args) => window.__TAURI_INTERNALS__.invoke(...args);
  const stage = phase => inv("reference_gui_receipt", { phase });
  const models = ["runtime", "sensevoice", "align", "vad", "punctuate"].sort().join(",");
  const read = () => inv("component_action", { op: "list", id: "", input: null });
  const root = () => document.querySelector("dialog.component-manager:not(.component-reference-confirm)[open]");
  const modal = () => document.querySelector("dialog.component-reference-confirm[open]");
  const nextTick = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
  const button = (parent, label) => [...(parent?.querySelectorAll("button") ?? [])]
    .find(item => !item.disabled && (item.textContent.trim() === label || item.getAttribute("aria-label") === label));
  async function until(test, token, timeout = 45_000) {
    const expire = Date.now() + timeout;
    while (Date.now() < expire) {
      const result = await test();
      if (result) return result;
      await nextTick();
    }
    throw new Error(token);
  }
  const yes = (value, token) => { if (value) return value; throw new Error(token); };
  const active = reply => reply.models.filter(item => item.installed).map(item => item.id).sort().join(",");
  const current = mode => ["dismiss", "dismissed", "install", "accepted"].includes(mode);
  const neverStarted = reply => !active(reply) && reply.models.every(row => !row.progress);
  async function run() {
    const mode = window.__hatecutReferenceGuiMode;
    yes(current(mode), "unexpected-verification-mode");
    await stage("start");
    const open = await until(() => button(document, "模型与组件"), "home-button-timeout");
    const fresh = await read();
    if (mode === "accepted" || mode === "dismissed") {
      await nextTick(1200);
      yes(!modal() && !root(), "startup-prompt-repeated");
      yes(mode === "accepted" ? (fresh.referenceConsent?.accepted === true && active(fresh) === models)
        : (fresh.referenceConsent?.dismissed === true && fresh.referenceConsent?.accepted === false && neverStarted(fresh)),
      "existing-state-not-persisted");
      if (mode === "accepted") { await stage("passed"); return; }
      open.click();
      (await until(() => button(root(), "安装推荐模型"), "manual-install-missing")).click();
    } else {
      yes(!fresh.source && fresh.referenceConsent?.accepted === false && !fresh.referenceConsent?.dismissed &&
        neverStarted(fresh), "expected-empty-home");
    }
    await until(modal, "startup-agreement-missing");
    yes(modal().getAttribute("aria-label") === "模型使用协议", "wrong-agreement");
    yes(modal().querySelector("details")?.open === false, "sources-not-collapsed");
    yes(modal().querySelector("a")?.pathname.endsWith("/MODEL_LICENSE"), "protocol-link-missing");

    if (mode === "dismiss" || mode === "dismissed") {
      button(modal(), "暂不启用").click();
      await until(() => !modal(), "dismiss-did-not-close");
      const result = await read();
      yes(result.referenceConsent?.dismissed && !result.referenceConsent?.accepted &&
        neverStarted(result), "dismiss-accepted-or-installed");
      await stage("passed");
      return;
    }

    yes(!root(), "premature-model-panel");
    button(modal(), "同意并继续").click();
    await until(() => !modal() && button(root(), "安装推荐模型"), "consent-did-not-open-panel");
    yes(!root().textContent.includes("协议"), "inline-protocol");
    root().tabIndex = -1;
    root().focus();
    yes(document.activeElement === root(), "unable-to-focus-dialog");
    yes(getComputedStyle(root()).outlineStyle === "none", "container-has-focus-ring");
    root().removeAttribute("tabindex");
    await nextTick(500);
    const accepted = await read();
    yes(accepted.referenceConsent?.accepted === true && neverStarted(accepted), "consent-started-install");
    await stage("consent-alone-no-download");

    button(root(), "安装推荐模型").click();
    await until(async () => {
      yes(!modal(), "already-consented-prompted-again");
      return active(await read()) === models;
    }, "suite-not-installed", 420_000);
    await until(() => root()?.textContent.includes("所有模型已就绪"), "missing-gui-completion");
    const result = await read();
    yes(result.referenceConsent?.accepted === true &&
      result.source === "https://github.com/sherlockirene/HateCut/releases/download/dependencies", "unexpected-model-source");
    await stage("passed");
  }
  void run().catch(error => stage(
    typeof error.message === "string" && /^[a-z-]{1,40}$/.test(error.message) ? "fail-" + error.message : "fail-gui-driver"
  ));
})();
