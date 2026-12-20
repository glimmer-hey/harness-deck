/**
 * Brand deck — client half.
 *
 * 两件事合成一个插件：
 *  1. 品牌位：把侧栏的 `sidebar.brand.name` 换成自定义文字或图片，鲸鱼图标不动。
 *  2. 版本入口：品牌行右侧常驻一枚版本胶囊，点开看当前宿主的本版更新说明。
 *
 * 零轮询：启动时有界重试插胶囊，之后只监听品牌行自身与窗口聚焦。
 */
(() => {
  const PLUGIN_ID = "harness-deck";
  const PLUGIN_VERSION = "1.4.2";
  const STYLE_ID = PLUGIN_ID + "-style";
  const CHIP_ID = PLUGIN_ID + "-chip";
  const STORAGE_KEY = PLUGIN_ID + ".config";
  const DIAG_KEY = PLUGIN_ID + ".diag";
  const NOTES_KEY = PLUGIN_ID + ".notes.v1";
  const REPO = "deepseek-ai/deepseek-harness";
  const VERSION_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
  const MAX_WIDTH = 200;
  const DEFAULT_WIDTH = 180;
  const MAX_HEIGHT = 24;
  const DEFAULT_HEIGHT = 22;

  const FONTS = {
    host: "inherit",
    sans: 'system-ui, -apple-system, "PingFang SC", "Helvetica Neue", sans-serif',
    serif: 'Georgia, "Songti SC", "Times New Roman", serif',
    mono: "ui-monospace, SFMono-Regular, Menlo, monospace"
  };
  const FITS = ["contain", "fill", "cover"];
  const ALIGNS = ["left", "center", "right"];

  let React = null;
  let pluginCtx = null;
  const h = (type, props, ...children) => React.createElement(type, props, ...children);

  /* ---------------- configuration ---------------- */

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  let cache = null;
  let writeTimer = null;
  const listeners = new Set();

  function normalize(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const str = (v) => (typeof v === "string" ? v : "");
    const family = str(s.fontFamily);
    const fit = str(s.imgFit);
    const align = str(s.align);
    const weight = num(s.fontWeight, 600);
    return {
      text: str(s.text),
      fontFamily: Object.prototype.hasOwnProperty.call(FONTS, family) ? family : "host",
      fontWeight: [400, 500, 600, 700].indexOf(weight) >= 0 ? weight : 600,
      italic: s.italic === true,
      darkImg: str(s.darkImg),
      lightImg: str(s.lightImg),
      imgFit: FITS.indexOf(fit) >= 0 ? fit : "contain",
      align: ALIGNS.indexOf(align) >= 0 ? align : "left",
      width: clamp(num(s.width, DEFAULT_WIDTH), 0, MAX_WIDTH),
      height: clamp(num(s.height, DEFAULT_HEIGHT), 12, MAX_HEIGHT),
      gap: clamp(num(s.gap, 10), 0, 80),
      showVersion: s.showVersion !== false,
      chipFull: s.chipFull !== false,
      brandEnabled: s.brandEnabled !== false,
      showSearchTab: s.showSearchTab !== false
    };
  }

  /**
   * 配置写入时带版本标记，读取时不因版本变化而丢弃：
   * 只要还能解析成对象，就沿用上一版留下的设置，只把版本标记改写成当前版本。
   * 这样升版不会把用户填的品牌文字、上传的图片和三个开关清空；
   * 单字段校验交给 normalize，坏值仍会退回默认。
   */
  function getConfig() {
    if (!cache) {
      let raw = {};
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed;
        }
      } catch (e) { raw = {}; }
      cache = normalize(raw);
      // 存过配置才需要改标记；首次启动不额外写盘。
      if (raw.__version && raw.__version !== PLUGIN_VERSION) flush();
    }
    return cache;
  }

  function effective(cfg) {
    const hasImage = !!(cfg.darkImg || cfg.lightImg);
    const hasText = cfg.text.trim() !== "";
    return { hasImage: hasImage, hasText: hasText, active: hasImage || hasText };
  }

  /**
   * 诊断：把最近若干次注册事件写进 localStorage，供没有控制台时定位「设置不生效」。
   * 只记事件名与关键值，不记品牌文字与图片本身。
   */
  function diag(event, extra) {
    try {
      const prev = JSON.parse(window.localStorage.getItem(DIAG_KEY) || "[]");
      const list = Array.isArray(prev) ? prev : [];
      list.push(Object.assign({ at: new Date().toISOString(), v: PLUGIN_VERSION, ev: event }, extra || {}));
      window.localStorage.setItem(DIAG_KEY, JSON.stringify(list.slice(-40)));
    } catch (e) {}
  }

  /** 品牌位整体：与鲸鱼的间距放在外层；宽度大于 0 时成为对齐用的区域。 */
  function wrapStyle(cfg) {
    const style = {
      display: "inline-flex",
      alignItems: "center",
      minWidth: 0,
      marginLeft: cfg.gap + "px",
      "--br-h": cfg.height + "px"
    };
    if (cfg.width > 0) {
      style.width = cfg.width + "px";
      style.justifyContent = cfg.align === "center" ? "center"
        : cfg.align === "right" ? "flex-end" : "flex-start";
    }
    return style;
  }

  function imgStyle(cfg) {
    return {
      height: cfg.height + "px",
      width: cfg.width > 0 ? "100%" : "auto",
      maxWidth: "none",
      maxHeight: "none",
      objectFit: cfg.imgFit === "fill" ? "fill" : cfg.imgFit === "cover" ? "cover" : "contain",
      flex: "none"
    };
  }

  function textStyle(cfg) {
    return {
      fontFamily: FONTS[cfg.fontFamily],
      fontWeight: cfg.fontWeight,
      fontStyle: cfg.italic ? "italic" : "normal"
    };
  }

  function emit() {
    listeners.forEach((fn) => { try { fn(); } catch (e) {} });
  }

  function flush() {
    if (writeTimer !== null) { clearTimeout(writeTimer); writeTimer = null; }
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(Object.assign({}, cache, { __version: PLUGIN_VERSION }))
      );
    } catch (e) {}
  }

  function update(patch) {
    cache = Object.assign({}, getConfig(), patch);
    if (writeTimer !== null) clearTimeout(writeTimer);
    writeTimer = setTimeout(function () { writeTimer = null; flush(); }, 200);
    emit();
  }

  function reset() {
    cache = normalize({});
    if (writeTimer !== null) { clearTimeout(writeTimer); writeTimer = null; }
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    emit();
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  /* ---------------- styles ---------------- */

  const CSS = [
    "[data-br-img]{user-select:none;pointer-events:none;display:block;}",
    "[data-br-img][data-br-tone=dark]{display:none !important;}",
    "body[data-ds-dark-theme] [data-br-img][data-br-tone=dark]{display:block !important;}",
    "body[data-ds-dark-theme] [data-br-img][data-br-tone=light]{display:none !important;}",
    "[data-br-text]{height:var(--br-h,24px);line-height:var(--br-h,24px);font-size:calc(var(--br-h,24px) * .78);letter-spacing:.02em;white-space:nowrap;color:var(--dsw-alias-label-primary);display:inline-block;}"
  ].join("\n");

  function ensureStyle() {
    if (typeof document === "undefined") return;
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    (document.head || document.documentElement).appendChild(el);
  }


  /* ---------------- version: local cache ---------------- */

  const readNotes = () => {
    try {
      const raw = window.localStorage.getItem(NOTES_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) { return null; }
  };
  const writeNotes = (value) => { try { window.localStorage.setItem(NOTES_KEY, JSON.stringify(value)); } catch (e) { /* ignore */ } };

  /* ---------------- version: running host version ---------------- */

  function fromUserAgent() {
    const ua = String(navigator.userAgent || "");
    const matches = ua.match(/[A-Za-z][A-Za-z ._-]*\/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g) || [];
    const versions = matches.map((item) => item.split("/").pop()).filter((v) => VERSION_RE.test(v));
    return versions.find((v) => v.indexOf("-") >= 0) || versions[0] || "";
  }
  function fromGlobals() {
    const found = [];
    const visit = (value, path, depth) => {
      if (depth > 2 || !value || typeof value !== "object") return;
      let keys = [];
      try { keys = Object.keys(value); } catch (e) { return; }
      for (const key of keys.slice(0, 30)) {
        let next;
        try { next = value[key]; } catch (e) { continue; }
        if (typeof next === "string" && VERSION_RE.test(next) && /version/i.test(key)) found.push(next);
        else if (next && typeof next === "object") visit(next, path + "." + key, depth + 1);
      }
    };
    let keys = [];
    try { keys = Object.keys(window); } catch (e) { /* ignore */ }
    for (const key of keys.slice(0, 120)) {
      if (!/boot|version|harness|config|app/i.test(key)) continue;
      try { visit(window[key], key, 0); } catch (e) { /* ignore */ }
    }
    const preferred = found.find((v) => v.indexOf("-") >= 0) || found[0] || "";
    return preferred.replace(/^v/, "");
  }
  const runningVersion = (fromUserAgent() || fromGlobals()).replace(/^v/, "");
  const shortLabel = (version) => (version || "").replace(/^v?\d+\.\d+\.\d+-/, "") || "版本";

  /* ---------------- version: release notes ---------------- */

  const toText = (body) => typeof body === "string"
    ? body.replace(/<h3[^>]*>/gi, "\n## ").replace(/<\/h3>/gi, "\n").replace(/<[^>]+>/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/`/g, "").replace(/\n{3,}/g, "\n\n").trim()
    : "";
  function matchesRelease(release, version) {
    if (!release) return false;
    const name = String(release.tag_name || "");
    const title = String(release.name || "").replace(/^v/, "");
    return name === version || name.endsWith("v" + version) || title === version;
  }
  async function fetchNotes(version) {
    const res = await fetch("https://api.github.com/repos/" + REPO + "/releases?per_page=10", { headers: { accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const list = await res.json();
    const rel = Array.isArray(list) ? list.find((item) => matchesRelease(item, version)) : null;
    return {
      version: version,
      text: rel ? toText(rel.body) : "",
      publishedAt: rel ? rel.published_at : "",
      url: rel ? rel.html_url : "https://github.com/" + REPO + "/releases/tag/" + encodeURIComponent(version),
      fetchedAt: Date.now()
    };
  }

  /* ---------------- version: overlay ---------------- */

  let overlay = null;
  const onKey = (event) => { if (event.key === "Escape") closeOverlay(); };
  const node = (tag, css, text) => { const el = document.createElement(tag); if (css) el.style.cssText = css; if (text !== undefined) el.textContent = text; return el; };
  function closeOverlay() {
    if (!overlay) return;
    const dying = overlay;
    overlay = null;
    document.removeEventListener("keydown", onKey);
    dying.style.opacity = "0";
    setTimeout(() => { try { dying.remove(); } catch (e) { /* ignore */ } }, 120);
  }
  function inline(text) {
    const wrap = node("div", "flex:1 1 auto");
    String(text).split(/`([^`]+)`/).forEach((part, index) => {
      if (part === "") return;
      if (index % 2 === 1) wrap.appendChild(node("code", "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;padding:1px 5px;border-radius:5px;background:var(--border-subtle,#ffffff12)", part));
      else wrap.appendChild(document.createTextNode(part));
    });
    return wrap;
  }
  function renderBody(container, text) {
    container.textContent = "";
    if (!text) { container.appendChild(node("div", "opacity:.65", "该版本没有单独的更新说明。")); return; }
    let list = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) { list = null; continue; }
      if (line.indexOf("## ") === 0) {
        list = null;
        container.appendChild(node("div", "font-size:13px;font-weight:600;margin:20px 0 8px", line.slice(3)));
        container.appendChild(node("div", "height:1px;background:var(--border-subtle,#ffffff14);margin-bottom:10px"));
        continue;
      }
      if (line.indexOf("- ") === 0) {
        if (!list) { list = node("div", "display:flex;flex-direction:column;gap:6px;margin:2px 0 4px"); container.appendChild(list); }
        const row = node("div", "display:flex;gap:8px;align-items:flex-start");
        row.appendChild(node("span", "width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.45;margin-top:9px;flex:0 0 auto"));
        row.appendChild(inline(line.slice(2)));
        list.appendChild(row);
        continue;
      }
      list = null;
      container.appendChild(node("div", "margin:2px 0", line));
    }
  }
  function openOverlay(version) {
    closeOverlay();
    const veil = node("div", "position:fixed;inset:0;background:rgba(0,0,0,.36);backdrop-filter:blur(3px);z-index:12000;display:flex;align-items:center;justify-content:center;padding:40px;opacity:0;transition:opacity .12s ease");
    veil.addEventListener("click", (event) => { if (event.target === veil) closeOverlay(); });
    const card = node("div", "width:min(760px,100%);max-height:76vh;display:flex;flex-direction:column;border-radius:16px;background:var(--surface-raised,#1c1d20);color:var(--text-primary,#eee);border:1px solid var(--border-subtle,#ffffff1a);box-shadow:0 32px 80px rgba(0,0,0,.5);font-size:14px;line-height:1.7");
    card.addEventListener("click", (event) => event.stopPropagation());
    const head = node("div", "display:flex;align-items:flex-start;gap:12px;padding:24px 28px 12px");
    const titles = node("div", "flex:1 1 auto;min-width:0");
    const titleRow = node("div", "display:flex;align-items:center;gap:10px;flex-wrap:wrap");
    titleRow.appendChild(node("div", "font-size:19px;font-weight:600", version ? "版本 " + version : "版本说明"));
    if (version) titleRow.appendChild(node("span", "font-size:11px;line-height:18px;padding:0 7px;border-radius:999px;border:1px solid var(--border-subtle,#ffffff1f);opacity:.75", version.indexOf("-") >= 0 ? "预发布" : "正式版"));
    titles.appendChild(titleRow);
    const meta = node("div", "margin-top:4px;font-size:12px;opacity:.6", "正在读取…");
    titles.appendChild(meta);
    head.appendChild(titles);
    const close = node("button", "width:26px;height:26px;flex:0 0 auto;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;opacity:.55;cursor:pointer;font-size:16px;line-height:1", "×");
    close.type = "button";
    close.addEventListener("click", closeOverlay);
    head.appendChild(close);
    card.appendChild(head);
    const body = node("div", "padding:4px 28px 8px;overflow:auto;flex:1 1 auto;font-size:13.5px");
    card.appendChild(body);
    const foot = node("div", "display:flex;justify-content:flex-end;gap:8px;padding:12px 28px 18px;border-top:1px solid var(--border-subtle,#ffffff14)");
    const ghost = node("button", "height:30px;padding:0 12px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;font-size:13px;opacity:.8;cursor:pointer", "关闭");
    ghost.type = "button"; ghost.addEventListener("click", closeOverlay);
    const primary = node("button", "height:30px;padding:0 14px;border-radius:8px;border:1px solid transparent;background:var(--accent,#4f7cff);color:#fff;font-size:13px;font-weight:500;cursor:pointer", "在浏览器打开");
    primary.type = "button";
    foot.appendChild(ghost); foot.appendChild(primary);
    card.appendChild(foot);
    veil.appendChild(card);
    document.body.appendChild(veil);
    overlay = veil;
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => { veil.style.opacity = "1"; });

    const cached = readNotes();
    const applyValue = (value, fresh) => {
      meta.textContent = (fresh ? "来自 GitHub 的发布说明" : "本地缓存") + (value.publishedAt ? " · " + new Date(value.publishedAt).toLocaleDateString("zh-CN") : "");
      renderBody(body, value.text);
      primary.onclick = () => { try { window.open(value.url, "_blank", "noopener"); } catch (e) { /* ignore */ } };
    };
    if (cached && cached.version === version && cached.text) applyValue(cached, false);
    else { body.appendChild(node("div", "opacity:.6", "正在读取…")); }
    if (!version) { meta.textContent = "未识别宿主版本"; return; }
    fetchNotes(version).then((value) => {
      writeNotes(value);
      if (overlay === veil) applyValue(value, true);
    }, (error) => {
      if (!(cached && cached.version === version)) {
        meta.textContent = "读取失败";
        body.textContent = "";
        body.appendChild(node("div", "opacity:.75", "读取更新说明失败：" + (error && error.message ? error.message : String(error))));
      }
    });
  }

  /* ---------------- version: chip in the brand row ---------------- */

  function brandRow() {
    let brand = null;
    for (const el of document.querySelectorAll("[class*=\"brand\"], [class*=\"Brand\"]")) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 80 && rect.width > 60) { brand = el; break; }
    }
    if (!brand) return null;
    let row = brand;
    for (let i = 0; i < 5 && row.parentElement; i += 1) {
      const rect = row.getBoundingClientRect();
      if (rect.width >= 200 || rect.height > 72) break;
      row = row.parentElement;
    }
    return row;
  }
  function removeChip() {
    const chip = document.getElementById(CHIP_ID);
    if (chip) { try { chip.remove(); } catch (e) { /* ignore */ } }
  }
  function paintChip(host, version) {
    let chip = document.getElementById(CHIP_ID);
    if (!chip) {
      chip = node("button", "margin-left:auto;height:22px;display:inline-flex;align-items:center;padding:0 10px;border-radius:8px;border:1px solid var(--border-strong,#8886);background:transparent;color:inherit;font-size:11px;font-weight:500;cursor:pointer;flex:0 0 auto");
      chip.id = CHIP_ID;
      chip.type = "button";
      chip.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); openOverlay(chip.dataset.version || ""); });
    }
    if (chip.parentElement !== host) host.appendChild(chip);
    chip.dataset.version = version;
    const full = version || "版本";
    const cut = getConfig().chipFull ? full.indexOf("-") : -1;
    if (cut > 0) {
      /* 预发布版本全称较长：在连字符处折成两行（0.3.0 / rc.4），不占横向空间。 */
      chip.style.height = "24px";
      chip.style.padding = "1px 8px";
      chip.style.flexDirection = "column";
      chip.style.justifyContent = "center";
      chip.style.lineHeight = "1";
      chip.style.whiteSpace = "nowrap";
      chip.textContent = "";
      chip.appendChild(node("span", "font-size:10px;font-weight:600", full.slice(0, cut)));
      chip.appendChild(node("span", "font-size:9px;opacity:.72", full.slice(cut + 1)));
    } else {
      chip.style.height = "22px";
      chip.style.padding = "0 10px";
      chip.style.flexDirection = "row";
      chip.style.justifyContent = "";
      chip.style.lineHeight = "";
      chip.textContent = getConfig().chipFull ? full : shortLabel(version);
    }
    chip.title = version ? "当前版本 " + version + "：查看本版更新说明" : "查看版本更新说明";
  }
  let observer = null;
  function ensureChip() {
    if (!getConfig().showVersion) { removeChip(); return; }
    const host = brandRow();
    if (!host) return;
    paintChip(host, runningVersion);
    if (!observer && document.getElementById(CHIP_ID)) {
      observer = new MutationObserver(() => {
        const cfg = getConfig();
        if (!cfg.showVersion) { removeChip(); return; }
        if (!document.getElementById(CHIP_ID)) {
          try { const again = brandRow(); if (again) paintChip(again, runningVersion); } catch (e) { /* ignore */ }
        }
      });
      observer.observe(host, { childList: true });
    }
  }
  /* ---------------- settings panel ---------------- */

  const S = {
    page: { display: "flex", flexDirection: "column", gap: "18px", padding: "14px 20px 24px", maxWidth: "760px" },
    groupTitle: { fontSize: "12px", fontWeight: 600, letterSpacing: ".04em", color: "var(--dsw-alias-label-secondary)", marginBottom: "2px" },
    grid: { display: "grid", gridTemplateColumns: "68px minmax(0, 1fr)", gap: "10px 14px", alignItems: "center" },
    rowLabel: { fontSize: "13px", color: "var(--dsw-alias-label-primary)", whiteSpace: "nowrap" },
    body: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
    hint: { fontSize: "11.5px", lineHeight: "17px", color: "var(--dsw-alias-label-secondary)", marginTop: "2px" },
    warn: { fontSize: "11.5px", lineHeight: "17px", color: "var(--dsw-alias-state-warning-primary, #c98a00)" },
    btn: { fontSize: "12px", lineHeight: "18px", padding: "4px 10px", borderRadius: "7px", border: "0.5px solid var(--dsw-alias-border-l2)", background: "transparent", color: "var(--dsw-alias-label-primary)", cursor: "pointer" },
    btnOn: { fontSize: "12px", lineHeight: "18px", padding: "4px 10px", borderRadius: "7px", border: "0.5px solid var(--dsw-alias-state-business-primary)", background: "var(--dsw-alias-state-business-primary)", color: "#fff", cursor: "pointer" },
    input: { fontSize: "13px", lineHeight: "20px", padding: "5px 9px", width: "100%", boxSizing: "border-box", borderRadius: "7px", border: "0.5px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-base)", color: "var(--dsw-alias-label-primary)", outline: "none" },
    slider: { width: "100%", maxWidth: "300px" },
    value: { fontSize: "12px", color: "var(--dsw-alias-label-secondary)", minWidth: "62px", fontVariantNumeric: "tabular-nums" },
    thumb: { width: "132px", height: "44px", borderRadius: "7px", border: "0.5px solid var(--dsw-alias-border-l2)", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", flex: "none" },
    divider: { height: "0.5px", background: "var(--dsw-alias-border-l2)" },
    preview: { display: "flex", gap: "10px", flexWrap: "wrap" },
    pvBox: { display: "flex", alignItems: "center", padding: "12px 14px", borderRadius: "8px", border: "0.5px solid var(--dsw-alias-border-l2)", minWidth: "280px", overflow: "hidden" },
    footer: { display: "flex", justifyContent: "flex-end" },
    rowCard: { padding: "8px 10px", borderRadius: "8px", border: "0.5px solid var(--dsw-alias-border-l2)", display: "flex", flexDirection: "column", gap: "2px" },
    badge: { fontSize: "11px", lineHeight: "18px", padding: "0 6px", borderRadius: "999px", border: "0.5px solid var(--dsw-alias-border-l2)", color: "var(--dsw-alias-label-secondary)" },
    code: { fontSize: "11px", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", color: "var(--dsw-alias-label-secondary)" }
  };

  function Seg(props) {
    return h("div", { style: S.body },
      props.options.map((o) =>
        h("button", {
          key: String(o.value), type: "button",
          style: props.value === o.value ? S.btnOn : S.btn,
          onClick: function () { props.onChange(o.value); }
        }, o.label)
      )
    );
  }

  function Row(props) {
    return h("div", { style: S.rowLabel }, props.label);
  }

  function Thumb(props) {
    return h("div", { style: Object.assign({ background: props.dark ? "#1b1b1c" : "#f5f5f5" }, S.thumb) },
      props.src
        ? h("img", { src: props.src, alt: "", style: { maxHeight: "34px", maxWidth: "120px", objectFit: "contain" } })
        : h("span", { style: { fontSize: "11.5px", color: props.dark ? "#8a8a8a" : "#999" } }, "未设置")
    );
  }

  /**
   * 品牌位：接管 `sidebar.brand.name` 的组件。
   * 有图显示图（深浅两套，靠 CSS 切换），没图但有文字显示文字，两者都空返回 null。
   * 1.4.0 合并两个插件时这个组件被漏掉，导致注册时报 `Brand is not defined`、设置写了不生效；
   * tests/slots.test.mjs 会拦住同类遗漏。
   */
  function Brand() {
    const [cfg, setCfg] = React.useState(getConfig());
    React.useEffect(() => subscribe(() => setCfg(getConfig())), []);
    ensureStyle();

    const state = effective(cfg);
    const wrap = wrapStyle(cfg);

    if (state.hasImage) {
      const lightSrc = cfg.lightImg || cfg.darkImg;
      const darkSrc = cfg.darkImg || cfg.lightImg;
      return h("span", { style: wrap },
        h("img", { "data-br-img": "1", "data-br-tone": "light", src: lightSrc, alt: "", draggable: false, style: imgStyle(cfg) }),
        h("img", { "data-br-img": "1", "data-br-tone": "dark", src: darkSrc, alt: "", draggable: false, style: imgStyle(cfg) })
      );
    }
    if (state.hasText) {
      return h("span", { style: wrap }, h("span", { "data-br-text": "1", style: textStyle(cfg) }, cfg.text));
    }
    return null;
  }

  function Settings() {
    const [cfg, setCfg] = React.useState(getConfig());
    const [busy, setBusy] = React.useState("");
    React.useEffect(() => subscribe(() => setCfg(getConfig())), []);

    function pick(tone, file) {
      if (!file) return;
      setBusy(tone);
      const reader = new FileReader();
      reader.onload = function () {
        const im = new Image();
        im.onload = function () {
          try {
            const targetH = clamp(Math.round(getConfig().height * 3), 72, 144);
            const w = Math.max(1, Math.round(im.width * (targetH / im.height)));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = targetH;
            const ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, w, targetH);
            ctx.drawImage(im, 0, 0, w, targetH);
            let url = "";
            try { url = canvas.toDataURL("image/webp", 0.92); } catch (e) { url = ""; }
            if (!url || url.indexOf("data:image/") !== 0) {
              try { url = canvas.toDataURL("image/png"); } catch (e) { url = ""; }
            }
            if (url) update(tone === "dark" ? { darkImg: url } : { lightImg: url });
          } catch (e) {}
          setBusy("");
        };
        im.onerror = function () { setBusy(""); };
        im.src = reader.result;
      };
      reader.onerror = function () { setBusy(""); };
      reader.readAsDataURL(file);
    }

    function picker(tone, text) {
      const id = PLUGIN_ID + "-pick-" + tone;
      return h("span", { style: { display: "inline-flex" } },
        h("input", {
          id: id, type: "file", accept: "image/*", style: { display: "none" },
          onChange: function (e) {
            const f = e.target.files && e.target.files[0];
            pick(tone, f);
            e.target.value = "";
          }
        }),
        h("label", { htmlFor: id, style: S.btn }, busy === tone ? "处理中…" : text)
      );
    }

    function imageRow(tone) {
      const src = tone === "dark" ? cfg.darkImg : cfg.lightImg;
      return h("div", { style: S.body },
        h(Thumb, { src: src, dark: tone === "dark" }),
        picker(tone, src ? "更换" : "选择"),
        src
          ? h("button", {
              type: "button", style: S.btn,
              onClick: function () { update(tone === "dark" ? { darkImg: "" } : { lightImg: "" }); }
            }, "清除")
          : null
      );
    }

    function previewPane(dark) {
      const bg = dark ? "#171717" : "#f5f5f5";
      const fg = dark ? "#ffffff" : "#111111";
      const state = effective(cfg);
      const inner = {};
      if (cfg.width > 0) {
        inner.width = cfg.width + "px";
        inner.justifyContent = cfg.align === "center" ? "center" : cfg.align === "right" ? "flex-end" : "flex-start";
      }
      let body;
      if (state.hasImage) {
        const src = dark ? (cfg.darkImg || cfg.lightImg) : (cfg.lightImg || cfg.darkImg);
        body = h("img", { src: src, alt: "", style: imgStyle(cfg) });
      } else if (state.hasText) {
        body = h("span", {
          style: Object.assign(textStyle(cfg), {
            color: fg,
            fontSize: Math.round(cfg.height * 0.78) + "px",
            letterSpacing: "0.02em",
            whiteSpace: "nowrap"
          })
        }, cfg.text);
      } else {
        body = h("span", {
          style: { color: fg, fontSize: "18px", fontWeight: 600, letterSpacing: "0.04em", lineHeight: "24px", whiteSpace: "nowrap" }
        }, "DeepSeek");
      }
      return h("div", { style: Object.assign({ background: bg }, S.pvBox) },
        h("span", { style: { color: fg, opacity: 0.85, fontSize: "15px", marginRight: "6px", flex: "none" } }, "\u25CF"),
        h("div", { style: Object.assign({ display: "inline-flex", alignItems: "center", minWidth: 0 }, inner) }, body)
      );
    }

    const state = effective(cfg);

    return h("div", { style: S.page },

      h("div", { style: S.groupTitle }, "内容"),
      h("div", { style: S.grid },
        h(Row, { label: "品牌位" }),
        h(Seg, {
          value: cfg.brandEnabled,
          options: [
            { value: true, label: "启用" },
            { value: false, label: "停用" }
          ],
          onChange: function (v) { update({ brandEnabled: v }); }
        }),
        h(Row, { label: "文字" }),
        h("div", { style: S.body },
          h("input", {
            type: "text", value: cfg.text, placeholder: "留空则使用宿主默认品牌",
            style: S.input,
            onChange: function (e) { update({ text: e.target.value }); }
          })
        ),
        state.hasImage ? h(Row, { label: "" }) : null,
        state.hasImage
          ? h("div", { style: S.warn }, "图片优先：这个位置的文字不会显示，清除图片后才会生效。")
          : null
      ),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "图片"),
      h("div", { style: S.grid },
        h(Row, { label: "深色主题" }),
        imageRow("dark"),
        h(Row, { label: "浅色主题" }),
        imageRow("light"),
        h(Row, { label: "填充" }),
        h(Seg, {
          value: cfg.imgFit,
          options: [
            { value: "contain", label: "完整" },
            { value: "fill", label: "拉伸" },
            { value: "cover", label: "等比满铺" }
          ],
          onChange: function (v) { update({ imgFit: v }); }
        })
      ),
      h("div", { style: S.hint }, "图片优先于文字；只需一张时两个主题共用。填充依赖下方宽度：宽度为自动时按高度等比缩放。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "字体"),
      h("div", { style: S.grid },
        h(Row, { label: "字体" }),
        h(Seg, {
          value: cfg.fontFamily,
          options: [
            { value: "host", label: "跟随宿主" },
            { value: "sans", label: "无衬线" },
            { value: "serif", label: "衬线" },
            { value: "mono", label: "等宽" }
          ],
          onChange: function (v) { update({ fontFamily: v }); }
        }),
        h(Row, { label: "字重" }),
        h("div", { style: S.body },
          h(Seg, {
            value: cfg.fontWeight,
            options: [
              { value: 400, label: "常规" },
              { value: 600, label: "半粗" },
              { value: 700, label: "粗体" }
            ],
            onChange: function (v) { update({ fontWeight: v }); }
          }),
          h("button", {
            type: "button", style: cfg.italic ? S.btnOn : S.btn,
            onClick: function () { update({ italic: !cfg.italic }); }
          }, "斜体")
        )
      ),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "布局"),
      h("div", { style: S.grid },
        h(Row, { label: "高度" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 12, max: MAX_HEIGHT, step: 1, value: cfg.height, style: S.slider,
            onChange: function (e) { update({ height: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.height + " px")
        ),
        h(Row, { label: "宽度" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 0, max: MAX_WIDTH, step: 4, value: cfg.width, style: S.slider,
            onChange: function (e) { update({ width: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.width > 0 ? cfg.width + " px" : "自动")
        ),
        h(Row, { label: "对齐" }),
        h(Seg, {
          value: cfg.align,
          options: [
            { value: "left", label: "左" },
            { value: "center", label: "中" },
            { value: "right", label: "右" }
          ],
          onChange: function (v) { update({ align: v }); }
        }),
        h(Row, { label: "间距" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 0, max: 80, step: 1, value: cfg.gap, style: S.slider,
            onChange: function (e) { update({ gap: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.gap + " px")
        )
      ),
      h("div", { style: S.hint }, "「宽度」是品牌位占用的横向区域，范围 0–200 px，默认 180 px；拉到最左（0）为自动，按内容收缩，此时对齐看不出差别。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "预览"),
      h("div", { style: S.preview }, previewPane(true), previewPane(false)),
      h("div", { style: S.hint }, state.active
        ? "左为深色主题，右为浅色主题；改动立即生效。"
        : "当前未填内容，界面使用宿主默认品牌；预览按宿主的字号与字重近似呈现，实际字形由宿主绘制。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "版本"),
      h("div", { style: S.grid },
        h(Row, { label: "版本胶囊" }),
        h(Seg, {
          value: cfg.showVersion,
          options: [
            { value: true, label: "显示" },
            { value: false, label: "隐藏" }
          ],
          onChange: function (v) { update({ showVersion: v }); }
        }),
        h(Row, { label: "胶囊文字" }),
        h(Seg, {
          value: cfg.chipFull,
          options: [
            { value: true, label: "全称" },
            { value: false, label: "尾段" }
          ],
          onChange: function (v) { update({ chipFull: v }); }
        }),
        h(Row, { label: "更新说明" }),
        h("div", { style: S.body },
          h("button", {
            type: "button", style: S.btn,
            onClick: function () { openOverlay(runningVersion); }
          }, "查看本版说明")
        )
      ),
      h("div", { style: S.hint }, "胶囊默认显示宿主版本号全称（如 0.3.0-rc.4），也可切到尾段（如 rc.4）；点开是这一版的更新内容；正文来自 GitHub Releases（GitHub 发行页），读一次后缓存在本机，版本不变就不再联网。当前版本：" + (runningVersion || "未识别") + "。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "插件搜索"),
      h("div", { style: S.grid },
        h(Row, { label: "搜索页签" }),
        h(Seg, {
          value: cfg.showSearchTab,
          options: [
            { value: true, label: "显示" },
            { value: false, label: "隐藏" }
          ],
          onChange: function (v) { update({ showSearchTab: v }); }
        })
      ),
      h("div", { style: S.hint }, "显示时「设置 → 插件」的页签栏多一个「插件搜索」页签：按名称、模块名或描述筛选组合包，行内可开关与卸载。"),

      h("div", { style: S.footer },
        h("button", { type: "button", style: S.btn, onClick: reset }, "恢复宿主默认")
      )
    );
  }


  /* ---------------- plugins page search tab (plugins.tab) ---------------- */

  function localizedText(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object") {
      if (typeof value.zh === "string" && value.zh) return value.zh;
      if (typeof value.en === "string" && value.en) return value.en;
      for (const key of Object.keys(value)) if (typeof value[key] === "string" && value[key]) return value[key];
    }
    return "";
  }

  function pluginSearchText(entry) {
    const meta = entry.meta || {};
    return [entry.entryId || "", entry.moduleName || "", localizedText(meta.title), localizedText(meta.description)].join(" ").toLowerCase();
  }

  function inventoryService() {
    try {
      if (pluginCtx && typeof pluginCtx.get === "function") {
        const svc = pluginCtx.get("remote.pluginInventory");
        if (svc && typeof svc.list === "function") return svc;
      }
    } catch (e) { /* ignore */ }
    try {
      const r = pluginCtx && pluginCtx.remote;
      if (r && r.pluginInventory && typeof r.pluginInventory.list === "function") return r.pluginInventory;
    } catch (e) { /* ignore */ }
    return null;
  }

  function SearchTab() {
    const [data, setData] = React.useState(null);
    const [query, setQuery] = React.useState("");
    const [note, setNote] = React.useState("");
    const [open, setOpen] = React.useState({});
    const [busy, setBusy] = React.useState("");
    const [arm, setArm] = React.useState("");
    const [message, setMessage] = React.useState("");

    const pm = () => { try { return pluginCtx && typeof pluginCtx.get === "function" ? pluginCtx.get("remote.pluginManager") : null; } catch (e) { return null; } };

    const load = () => {
      const svc = pm();
      if (!svc || typeof svc.listBundles !== "function") { setNote("unavailable"); return; }
      Promise.all([svc.listBundles({}), svc.listPlugins()]).then(([b, p]) => {
        if (b && b.ok && p && p.ok && Array.isArray(b.value)) { setData({ bundles: b.value, plugins: Array.isArray(p.value) ? p.value : [] }); setNote(""); }
        else setNote("读取失败");
      }, (err) => setNote(String(err && err.message ? err.message : err)));
    };
    React.useEffect(() => { load(); }, []);

    const act = (key, fn) => {
      setBusy(key); setMessage("");
      Promise.resolve(fn()).then((res) => {
        setBusy("");
        if (res && res.ok) {
          const app = res.value && res.value.application;
          setMessage(app === "restart-required" ? "已保存，重启宿主后生效" : app === "applied" ? "已生效" : app ? String(app) : "已完成");
          load();
        } else setMessage("操作失败：" + ((res && res.error && (res.error.message || res.error.code)) || "未知错误"));
      }, (err) => { setBusy(""); setMessage("操作失败：" + String(err && err.message ? err.message : err)); });
    };

    const bundles = data ? data.bundles : null;
    const byEntry = {};
    if (data) for (const item of data.plugins) if (item && item.entryId) byEntry[item.entryId] = item;

    const needle = query.trim().toLowerCase();
    function bundleText(b) {
      const m = b.meta || {};
      const parts = [b.name || "", localizedText(m.title), localizedText(m.description), b.description || ""];
      for (const r of (b.rows || [])) {
        const rm = r.meta || {};
        parts.push(r.moduleName || "", localizedText(rm.title), localizedText(rm.description));
      }
      return parts.join(" ").toLowerCase();
    }
    /* 只看「已安装」和「官方可选」：listBundles 还带 9 个官方运行骨架（base、web-app…），不算插件。 */
    const all = bundles ? bundles.filter((b) => b.installed || b.official) : null;
    const list = all ? (needle ? all.filter((b) => bundleText(b).indexOf(needle) >= 0) : all) : [];
    const bundleTitle = (b) => localizedText((b.meta || {}).title) || b.name || "未命名";
    const svc = pm();

    const switchButton = (on, disabled, onClick, tip) => h("button", {
      type: "button", title: tip, "aria-label": tip, disabled: disabled, onClick: onClick,
      style: { position: "relative", width: "30px", height: "18px", borderRadius: "9px", border: "0", padding: "0", cursor: disabled ? "default" : "pointer", flex: "0 0 auto",
        background: on ? "var(--dsw-alias-state-business-primary, #4a6cf7)" : "var(--dsw-alias-border-l2, #55556a)", opacity: disabled ? 0.5 : 1 }
    }, h("span", { style: { position: "absolute", top: "2px", left: on ? "14px" : "2px", width: "14px", height: "14px", borderRadius: "50%", background: "#fff", display: "block" } }));

    const renderBundle = (b) => {
      const rows = b.rows || [];
      const isOpen = !!open[b.name];
      const desc = localizedText((b.meta || {}).description) || b.description || "";
      const working = busy === b.name;
      const arming = arm === b.name;
      const icon = (b.meta || {}).icon;
      const initial = (bundleTitle(b) || "?").slice(0, 1);
      return h("div", { key: b.name, style: S.rowCard },
        h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
          icon
            ? h("img", { src: icon, alt: "", style: { width: "28px", height: "28px", borderRadius: "7px", objectFit: "contain", flex: "0 0 auto" } })
            : h("div", { style: { width: "28px", height: "28px", borderRadius: "7px", background: "var(--dsw-alias-bg-subtle, #ffffff14)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "12px", fontWeight: 600, flex: "0 0 auto" } }, initial),
          h("div", { style: { display: "flex", flexDirection: "column", minWidth: 0 } },
            h("span", { style: { fontSize: "13px", fontWeight: 600 } }, bundleTitle(b)),
            h("code", { style: S.code }, b.name || "")
          ),
          h("span", { style: S.badge }, b.enabled ? "已启用" : "未启用"),
          b.version ? h("span", { style: S.badge }, "v" + b.version) : null,
          h("div", { style: { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "6px", flex: "0 0 auto" } },
            rows.length ? h("button", {
              type: "button", style: S.btn,
              onClick: () => setOpen(Object.assign({}, open, { [b.name]: !isOpen }))
            }, isOpen ? "收起 " + rows.length + " 个子插件" : rows.length + " 个子插件") : null,
            switchButton(b.enabled, working || !svc, () => act(b.name, () => svc.setBundleEnabled(b.name, !b.enabled)), b.enabled ? "停用该组合包" : "启用该组合包"),
            b.removable ? (arming
              ? h("button", { type: "button", style: S.btnOn, disabled: working, onClick: () => { setArm(""); act(b.name, () => svc.removeBundle(b.name)); } }, "确认卸载")
              : h("button", { type: "button", style: S.btn, disabled: working, onClick: () => setArm(b.name) }, "卸载")) : null,
            arming ? h("button", { type: "button", style: S.btn, onClick: () => setArm("") }, "取消") : null
          )
        ),
        desc ? h("div", { style: S.hint }, desc) : null,
        isOpen ? h("div", { style: { display: "flex", flexDirection: "column", gap: "4px", marginTop: "4px" } },
          rows.map((r) => {
            const rm = r.meta || {};
            const live = r.entryId ? byEntry[r.entryId] : null;
            const on = live ? live.enabled : !!r.enabled;
            return h("div", { key: r.rowId || r.moduleName || "row", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
              h("span", { style: { fontSize: "12px" } }, localizedText(rm.title) || r.moduleName || r.rowId || "未命名"),
              h("span", { style: S.badge }, on ? "已启用" : "未启用"),
              h("span", { style: S.badge }, String((live && live.fiberPhase) || "—")),
              h("code", { style: S.code }, r.moduleName || ""),
              r.entryId ? h("div", { style: { marginLeft: "auto", flex: "0 0 auto" } },
                switchButton(on, busy === r.entryId, () => act(r.entryId, () => svc.setPluginEnabled(r.entryId, !on)), on ? "停用该子插件" : "启用该子插件")
              ) : null
            );
          })
        ) : null
      );
    };

    return h("div", { style: S.page },
      h("div", { style: S.groupTitle }, "插件搜索"),
      h("div", { style: S.body },
        h("input", {
          type: "search", value: query, placeholder: "按名称、模块名或描述筛选已安装插件…",
          style: Object.assign({}, S.input, { maxWidth: "480px" }),
          onChange: (e) => setQuery(e.target.value)
        }),
        h("span", { style: S.value }, all ? (needle ? list.length + " / " + all.length : all.length) + " 个组合包" : "")
      ),
      message ? h("div", { style: S.hint }, message) : null,
      note === "unavailable" ? h("div", { style: S.hint }, "这个宿主没有提供插件管理器接口，无法搜索。") : null,
      note && note !== "unavailable" ? h("div", { style: S.warn }, "读取插件清单失败：" + note) : null,
      !all && !note ? h("div", { style: S.hint }, "正在读取插件清单…") : null,
      all && list.length === 0 ? h("div", { style: S.hint }, needle ? "没有匹配的组合包或子插件。" : "插件清单为空。") : null,
      (function () {
        const groups = [
          { label: "官方插件 · 可选", items: list.filter((b) => b.official === true) },
          { label: "第三方插件 · 已启用", items: list.filter((b) => b.official !== true && b.enabled) },
          { label: "第三方插件 · 未启用", items: list.filter((b) => b.official !== true && !b.enabled) }
        ];
        return h("div", { style: { display: "flex", flexDirection: "column", gap: "16px" } },
          groups.map((g) => h("div", { key: g.label, style: { display: "flex", flexDirection: "column", gap: "6px" } },
            h("div", { style: { display: "flex", alignItems: "center", gap: "8px", margin: "6px 0 2px" } },
              h("span", { style: { width: "3px", height: "14px", borderRadius: "2px", background: "var(--dsw-alias-state-business-primary, #4a6cf7)", display: "inline-block" } }),
              h("span", { style: { fontSize: "13px", fontWeight: 700, letterSpacing: ".04em", color: "var(--dsw-alias-label-primary)" } }, g.label),
              h("span", { style: Object.assign({}, S.badge, { fontWeight: 600 }) }, String(g.items.length))
            ),
            g.items.length === 0 ? h("div", { style: S.hint }, "没有" + g.label + "。") : h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } }, g.items.map(renderBundle))
          ))
        );
      })(),
    );
  }

  /* ---------------- activation ---------------- */

  window.__ModuleLoader__.load({
    id: PLUGIN_ID,
    factory: (require2) => {
      React = require2("react");
      const exports = {};
      Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

      exports.inject = ["slots"];
      exports.apply = function apply(ctx) {
        if (typeof window === "undefined") return;
        ensureStyle();
        pluginCtx = ctx;
        diag("apply", { hasSlots: !!(ctx && ctx.slots) });

        /* 品牌位：只有填了文字或图片才接管，留空完全等同于宿主默认。 */
        let brandSync = null;
        ctx.slots.inject("sidebar.brand.name", () => {
          diag("brand.inject");
          let dispose = null;
          let registered = false;
          const sync = () => {
            const cfg = getConfig();
            const want = cfg.brandEnabled && effective(cfg).active;
            diag("brand.sync", { want: want, registered: registered });
            if (want === registered) return;
            if (registered && dispose) { dispose(); dispose = null; }
            registered = want;
            if (!want) return;
            try {
              dispose = ctx.slots.register(
                { name: "sidebar.brand.name", id: PLUGIN_ID + ".brand", priority: -1 },
                Brand
              );
              diag("brand.register.ok");
            } catch (e) {
              registered = false;
              diag("brand.register.error", { message: String((e && e.message) || e) });
              console.error("[harness-deck] register failed:", e);
            }
          };
          brandSync = sync;
          sync();
          const off = subscribe(sync);
          return () => {
            off();
            brandSync = null;
            if (dispose) dispose();
          };
        });

        /* 兜底：槽声明或组件渲染的时机不稳时，前几秒多次重试，避免一次失败就永久不接管。 */
        [300, 800, 1500, 2500, 4000].forEach(function (ms) {
          setTimeout(function () { if (brandSync) brandSync(); }, ms);
        });

        /* 设置面板：品牌设置与版本开关同屏。 */
        ctx.slots.inject("settings.section", () =>
          ctx.slots.register(
            { name: "settings.section", id: PLUGIN_ID, order: 46, label: "Harness 甲板" },
            Settings
          )
        );

        /* 插件页搜索页签：宿主 settings.plugins.tab 已在 0.2.2-rc.3 删除，现用 plugins.tab（list slot）。 */
        ctx.slots.inject("plugins.tab", () => {
          let dispose = null;
          let registered = false;
          const syncTab = () => {
            const want = getConfig().showSearchTab;
            if (want === registered) return;
            if (registered && dispose) { dispose(); dispose = null; }
            registered = want;
            if (!want) return;
            try {
              dispose = ctx.slots.register(
                { name: "plugins.tab", id: PLUGIN_ID + ".search", order: 70, label: "插件搜索" },
                SearchTab
              );
            } catch (e) {
              registered = false;
              console.error("[harness-deck] register search tab failed:", e);
            }
          };
          syncTab();
          const off = subscribe(syncTab);
          return () => {
            off();
            if (dispose) dispose();
          };
        });

        /* 版本胶囊：启动时有界重试，之后只靠品牌行自身变化与窗口聚焦兜底。 */
        const timers = [0, 300, 800, 1500, 2500, 4000].map((ms) => setTimeout(ensureChip, ms));
        const revive = () => {
          if (getConfig().showVersion && !document.getElementById(CHIP_ID)) ensureChip();
        };
        window.addEventListener("focus", revive);
        const offConfig = subscribe(ensureChip);

        /* 版本只在重启时变化：与缓存比对一次，不同才联网补正文。 */
        const cached = readNotes();
        if (runningVersion && (!cached || cached.version !== runningVersion)) {
          setTimeout(() => { fetchNotes(runningVersion).then(writeNotes, () => {}); }, 1200);
        }

        if (typeof ctx.effect === "function") {
          ctx.effect(() => () => {
            timers.forEach(clearTimeout);
            window.removeEventListener("focus", revive);
            offConfig();
            if (observer) { observer.disconnect(); observer = null; }
            closeOverlay();
          });
        }
      };

      return exports;
    }
  });
})();
