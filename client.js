/**
 * harness-deck — client half（客户端半边）。
 *
 * 三件事合成一个插件：
 *  1. 品牌位：把侧栏的 `sidebar.brand.name` 换成自定义文字或图片，鲸鱼图标不动。
 *  2. 版本入口：品牌行右侧常驻一枚版本胶囊，点开看宿主更新说明（有更高且不降档的新版时先显示新版）。
 *  3. 插件搜索：插件页的 `plugins.tab` 页签，按分组筛选、排序、启停与跳详情。
 *
 * 分区索引（按出现顺序，便于定位）：
 *   configuration       配置读写、normalize、写盘失败提示、诊断记录
 *   styles              注入的 CSS 与设置页样式表 S
 *   version: local cache / running host version / release notes
 *   version: 最新版本检查  6 小时 TTL 缓存、稳定度分档、updateKind()
 *   version: overlay      更新说明浮层（含可选预览与返回当前版）
 *   version: chip         品牌行里的版本胶囊（DOM 注入 + 六次有界重试）
 *   settings panel        设置页：品牌 / 排版 / 版本 / 插件搜索 / 诊断
 *   plugins page search   plugins.tab 页签
 *   activation            apply()：插槽注入、注册同步、清理
 *
 * 零轮询：启动时有界重试插胶囊与品牌位，之后只监听品牌行自身与窗口聚焦。
 */
(() => {
  const PLUGIN_ID = "harness-deck";
  const PLUGIN_VERSION = "2.2.2";
  const STYLE_ID = PLUGIN_ID + "-style";
  const CHIP_ID = PLUGIN_ID + "-chip";
  const STORAGE_KEY = PLUGIN_ID + ".config";
  const DIAG_KEY = PLUGIN_ID + ".diag";
  /* v2：正文处理规则变了（截断英文段、跳过语言行），旧缓存里是处理过的文本，必须作废。 */
  const NOTES_KEY = PLUGIN_ID + ".notes.v3";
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

  /**
   * 取关联服务（Cordis associated service）。
   * 0.4 起键名用冒号 `remote:pluginManager`，运行时仍把旧的 `remote.pluginManager`
   * 归一化成冒号形式；0.3 及更早只认点号，所以两个键都试，先冒号后点号。
   */
  function remoteService(name) {
    if (!pluginCtx || typeof pluginCtx.get !== "function") return null;
    for (const key of [name.replace(".", ":"), name]) {
      try {
        const svc = pluginCtx.get(key);
        if (svc) return svc;
      } catch (e) { /* 该键在此宿主上不存在，试下一个 */ }
    }
    return null;
  }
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
      align: ALIGNS.indexOf(align) >= 0 ? align : "center",
      width: clamp(num(s.width, DEFAULT_WIDTH), 0, MAX_WIDTH),
      height: clamp(num(s.height, DEFAULT_HEIGHT), 12, MAX_HEIGHT),
      gap: clamp(num(s.gap, 0), 0, 80),
      showVersion: s.showVersion !== false,
      chipFull: s.chipFull !== false,
      brandEnabled: s.brandEnabled !== false,
      showSearchTab: s.showSearchTab !== false,
      notesLang: s.notesLang === "en" ? "en" : "zh"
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
      // 存过配置才需要改标记；首次启动不额外写盘。迁移时不广播，避免渲染期触发订阅者。
      if (raw.__version && raw.__version !== PLUGIN_VERSION) flush(true);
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
    } catch (e) { /* 诊断写不进去就放弃：记录诊断本身不能再抛错 */ }
  }

  /** 读出诊断记录（最近的在后）；设置页的「诊断」用它，用户不必再去翻浏览器存储。 */
  const readDiag = () => {
    try {
      const raw = window.localStorage.getItem(DIAG_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  };
  const clearDiag = () => {
    try { window.localStorage.removeItem(DIAG_KEY); } catch (e) { /* ignore */ }
  };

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
    /* 单个订阅者抛错不能连累其它订阅者，这里按设计吞掉。 */
    listeners.forEach((fn) => { try { fn(); } catch (e) { /* 有意静默 */ } });
  }

  /** 最近一次写盘失败的原因；空串表示正常。设置页据此提示，避免「改了但不生效」的静默失败。 */
  let writeError = "";
  const writeFailed = () => writeError;

  function flush(silent) {
    if (writeTimer !== null) { clearTimeout(writeTimer); writeTimer = null; }
    let ok = true;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(Object.assign({}, cache, { __version: PLUGIN_VERSION }))
      );
      writeError = "";
    } catch (e) {
      ok = false;
      writeError = String((e && e.message) || e) || "浏览器存储写入失败";
      diag("config.write.error", { message: writeError.slice(0, 120) });
    }
    if (!silent) emit();
    return ok;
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
    writeError = "";
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(DIAG_KEY);
      window.localStorage.removeItem(NOTES_KEY);
    } catch (e) {
      writeError = "清除本机配置失败：" + String((e && e.message) || e);
      diag("config.reset.error", { message: writeError.slice(0, 120) });
    }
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
    "[data-br-text]{height:var(--br-h,24px);line-height:var(--br-h,24px);font-size:calc(var(--br-h,24px) * .78);letter-spacing:.02em;white-space:nowrap;color:var(--dsw-alias-label-primary);display:inline-block;}",
    "#" + PLUGIN_ID + "-notes{scrollbar-width:none;-ms-overflow-style:none;}",
    "#" + PLUGIN_ID + "-notes::-webkit-scrollbar{width:0;height:0;}"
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

  /** 把一段 HTML 正文洗成纯文本（`## ` 标题 + `- ` 列表 + 段落）。 */
  const cleanBody = (raw) => String(raw || "")
    .replace(/<h3[^>]*>/gi, "\n## ").replace(/<\/h3>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/`/g, "").replace(/\n{3,}/g, "\n\n").trim();

  /**
   * 发布说明常是中英双段（英文段标题 id 以 en- 开头），拆开分别提供给界面切换：
   * 返回 { zh, en }；只存在一段时，另一段为空。
   */
  const splitRelease = (body) => {
    if (typeof body !== "string") return { zh: "", en: "" };
    const marker = /<h3[^>]*id="en-[^"]*"[^>]*>/i;
    const hit = marker.exec(body);
    if (!hit) {
      const only = cleanBody(body);
      /* 没有英文段标题时，按是否含中文判断这段属于哪种语言。 */
      return /[\u4e00-\u9fff]/.test(only) ? { zh: only, en: "" } : { zh: "", en: only };
    }
    const zh = cleanBody(body.slice(0, hit.index));
    const en = cleanBody(body.slice(hit.index));
    return { zh: zh, en: en };
  };
  function matchesRelease(release, version) {
    if (!release) return false;
    const name = String(release.tag_name || "");
    const title = String(release.name || "").replace(/^v/, "");
    return name === version || name.endsWith("v" + version) || title === version;
  }

  /** 从 tag 或标题里取出纯版本号：真实 tag 形如 `<产品名>-v0.3.0-rc.4`。 */
  const tagVersion = (text) => {
    const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\s*$/.exec(String(text || "").trim());
    return m ? m[1] : "";
  };
  const parseVer = (v) => {
    const parts = String(v || "").replace(/^v/, "").split("-");
    return { nums: parts[0].split(".").map((n) => Number(n) || 0), pre: parts.slice(1).join("-") };
  };
  /** -1 / 0 / 1；预发布版小于同号正式版。 */
  function compareVersions(a, b) {
    const pa = parseVer(a);
    const pb = parseVer(b);
    for (let i = 0; i < 3; i += 1) {
      const x = pa.nums[i] || 0;
      const y = pb.nums[i] || 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    if (pa.pre === pb.pre) return 0;
    if (pa.pre === "") return 1;
    if (pb.pre === "") return -1;
    return pa.pre < pb.pre ? -1 : 1;
  }

  /**
   * 两个候选，不能压成一个：
   *   latestRelease   整体最高的那一版。可能是比当前更低档的内测，只作可选预览。
   *   upgradeRelease  比当前更高、且稳定度不低于当前的那一版，这才是「有新版本」。
   * 上游同一周会连发 0.4.1-alpha.1 与 0.4.0-rc.2：只留一个最新版时 alpha 会把 rc.2 顶掉，
   * 用户点开胶囊只能看到 alpha 预览，读不到 rc.2 的说明。
   */
  let latestRelease = null;
  let upgradeRelease = null;
  function noteLatest(list) {
    const floor = runningVersion ? stabilityOf(runningVersion) : 0;
    let best = null;
    let bestUpgrade = null;
    for (const rel of list) {
      const v = tagVersion(rel && rel.tag_name) || tagVersion(rel && rel.name);
      if (!v) continue;
      const cand = { version: v, url: rel.html_url || "" };
      if (!best || compareVersions(v, best.version) > 0) best = cand;
      if (floor && stabilityOf(v) >= floor && (!bestUpgrade || compareVersions(v, bestUpgrade.version) > 0)) bestUpgrade = cand;
    }
    const same = (a, b) => (a ? a.version : "") === (b ? b.version : "");
    if (same(latestRelease, best) && same(upgradeRelease, bestUpgrade)) return;
    latestRelease = best;
    upgradeRelease = bestUpgrade;
    try { ensureChip(); } catch (e) { /* ignore */ }
  }
  /** 升级候选：比当前更高且不降档。 */
  const upgradeTarget = () => (upgradeRelease && runningVersion && compareVersions(upgradeRelease.version, runningVersion) > 0 ? upgradeRelease : null);
  /** 预览候选：比当前更高，但稳定度更低，只作可选预览。 */
  const previewTarget = () => {
    if (!latestRelease || !runningVersion) return null;
    if (compareVersions(latestRelease.version, runningVersion) <= 0) return null;
    return stabilityOf(latestRelease.version) < stabilityOf(runningVersion) ? latestRelease : null;
  };
  const updateAvailable = () => !!upgradeTarget();
  /** 写进缓存的形态（只存识别出来的两版，正文仍按需拉）。 */
  const cacheFace = (rel) => (rel ? { version: rel.version, url: rel.url } : null);

  /** 稳定度分档：alpha（内测）< beta（公测）< rc（发布候选）< 正式版。 */
  const STABILITY = { alpha: 1, beta: 2, rc: 3, stable: 4 };
  const stabilityOf = (version) => {
    const pre = String(version || "").split("-")[1] || "";
    if (!pre) return STABILITY.stable;
    const word = pre.replace(/[.\d].*$/, "");
    return STABILITY[word] || 0;
  };
  const stabilityLabel = (version) => {
    const rank = stabilityOf(version);
    return rank === STABILITY.stable ? "正式版" : rank === STABILITY.rc ? "发布候选" : rank === STABILITY.beta ? "公测" : rank === STABILITY.alpha ? "内测" : "未知档位";
  };

  /**
   * 更新类型：
   *  null      没有更高版本
   *  "upgrade" 更高版本且稳定度不低于当前（含升档、同档、转正式）——可以提示「有新版本」
   *  "preview" 更高版本但稳定度更低（如 rc → alpha）——只作可选预览，不推着用户升级
   */
  function updateKind() {
    if (upgradeTarget()) return "upgrade";
    if (previewTarget()) return "preview";
    return null;
  }

  /* 5 秒内的重复请求直接复用：打开浮层时「检查更新」与「取正文」用的是同一个接口。 */
  let releasesMemo = null;
  async function fetchReleases(force) {
    if (!force && releasesMemo && Date.now() - releasesMemo.at < 5000) return releasesMemo.list;
    /* 没有超时的话，请求一旦被挂住，浮层会永远停在「正在读取…」，用户看不出是失败还是慢。 */
    const abort = typeof AbortController === "function" ? new AbortController() : null;
    const timer = abort ? setTimeout(() => { try { abort.abort(); } catch (e) { /* ignore */ } }, 8000) : 0;
    try {
      const res = await fetch("https://api.github.com/repos/" + REPO + "/releases?per_page=10", {
        headers: { accept: "application/vnd.github+json" },
        signal: abort ? abort.signal : undefined
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const list = await res.json();
      const value = Array.isArray(list) ? list : [];
      releasesMemo = { at: Date.now(), list: value };
      return value;
    } catch (error) {
      if (abort && abort.signal && abort.signal.aborted) throw new Error("请求超时（8 秒），网络或代理没有返回 GitHub");
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchNotes(version) {
    const list = await fetchReleases();
    noteLatest(list);
    if (latestRelease || upgradeRelease) writeUpdate({ checkedAt: Date.now(), latest: cacheFace(latestRelease), upgrade: cacheFace(upgradeRelease) });
    const rel = list.find((item) => matchesRelease(item, version)) || null;
    return {
      version: version,
      texts: rel ? splitRelease(rel.body) : { zh: "", en: "" },
      publishedAt: rel ? rel.published_at : "",
      /* 兜底不再拼 tag：真实 tag 带产品名前缀，拼出来会 404，退回发行版列表页。 */
      url: rel ? rel.html_url : "https://github.com/" + REPO + "/releases",
      fetchedAt: Date.now()
    };
  }

  /* ---------------- version: 最新版本检查 ---------------- */

  /* v2：缓存从「只有一个最新版」改成「升级候选 + 预览候选」，旧结构读不出 upgrade 字段，
     会在 6 小时 TTL 内一直沿用旧结论、看不到同档新版；升键让它当场作废重扫。 */
  const UPDATE_KEY = PLUGIN_ID + ".update.v2";
  const UPDATE_TTL = 6 * 3600 * 1000;
  const readUpdate = () => {
    try {
      const raw = window.localStorage.getItem(UPDATE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) { return null; }
  };
  const writeUpdate = (value) => {
    try { window.localStorage.setItem(UPDATE_KEY, JSON.stringify(value)); } catch (e) { /* ignore */ }
  };
  const scannedLabel = (at) => (at ? new Date(at).toLocaleString("zh-CN", { hour12: false }) : "从未");

  /**
   * 读缓存或联网检查最新版本；force 为真时忽略 TTL。
   * 只看 TTL 内的缓存：过期才联网，窗口里点「检查更新」走强制。
   */
  async function checkLatest(force) {
    const cached = readUpdate();
    const fresh = !!(cached && cached.checkedAt && Date.now() - cached.checkedAt < UPDATE_TTL);
    if (!force && fresh) {
      if ((cached.latest && cached.latest.version) || (cached.upgrade && cached.upgrade.version)) {
        latestRelease = cached.latest && cached.latest.version ? cached.latest : null;
        upgradeRelease = cached.upgrade && cached.upgrade.version ? cached.upgrade : null;
        try { ensureChip(); } catch (e) { /* ignore */ }
      }
      return { ok: true, version: (cached.latest && cached.latest.version) || "", at: cached.checkedAt };
    }
    try {
      const list = await fetchReleases(force);
      noteLatest(list);
      const at = Date.now();
      const latest = cacheFace(latestRelease);
      writeUpdate({ checkedAt: at, latest: latest, upgrade: cacheFace(upgradeRelease) });
      diag("update.check", { latest: latest ? latest.version : "" });
      return { ok: true, version: latest ? latest.version : "", at: at };
    } catch (e) {
      const message = String((e && e.message) || e);
      diag("update.error", { message: message.slice(0, 120) });
      return { ok: false, error: message, at: (cached && cached.checkedAt) || 0 };
    }
  }

  /* ---------------- version: overlay ---------------- */

  let overlay = null;
  /* 浮层壳只建一次：之后切换版本只替换内容，不再销毁重建。 */
  let overlayUi = null;
  let overlayPriorFocus = null;
  /* 记住上一次浮层高度，下次打开从它起跳，切换版本时靠过渡而不是瞬跳。 */
  const onKey = (event) => { if (event.key === "Escape") closeOverlay(); };
  const node = (tag, css, text) => { const el = document.createElement(tag); if (css) el.style.cssText = css; if (text !== undefined) el.textContent = text; return el; };
  /**
   * 统一的小徽标：形状与宿主一致，配色全部走宿主主题令牌（--dsw-alias-*），
   * 不再硬编码蓝色，浅色与深色主题自动跟随。
   * tone: "muted"（档位等中性标注）| "link"（可点入口：蓝色文字，无下划线）。
   */
  /** 可点击的徽标：样式与 pill 完全一致，只是多一个动作。 */
  const pillAction = (text, tone, onClick, title) => {
    const el = pill(text, tone);
    el.style.cursor = "pointer";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    if (title) el.title = title;
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onClick(); }
    });
    return el;
  };

  const pill = (text, tone) => {
    const base = "display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:11px;line-height:1;white-space:nowrap;";
    const style = tone === "link"
      ? "border:1px solid var(--dsw-alias-state-business-primary,#4f7cff);color:var(--dsw-alias-state-business-primary,#4f7cff);"
      : "border:1px solid var(--dsw-alias-border-l2,#ffffff1f);color:var(--dsw-alias-label-secondary,#999);";
    return node("span", base + style, text);
  };
  function closeOverlay() {
    if (!overlay) return;
    const dying = overlay;
    overlay = null;
    if (overlayUi) { overlayUi.renderToken += 1; overlayUi = null; }
    document.removeEventListener("keydown", onKey);
    /* 关闭后把焦点还回打开前的元素（通常是品牌行里的胶囊）。 */
    try { if (overlayPriorFocus && overlayPriorFocus.focus) overlayPriorFocus.focus(); } catch (e) { /* ignore */ }
    overlayPriorFocus = null;
    dying.style.opacity = "0";
    setTimeout(() => { try { dying.remove(); } catch (e) { /* ignore */ } }, 120);
  }
  function inline(text) {
    const wrap = node("div", "flex:1 1 auto");
    String(text).split(/`([^`]+)`/).forEach((part, index) => {
      if (part === "") return;
      if (index % 2 === 1) wrap.appendChild(node("code", "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;padding:1px 5px;border-radius:5px;background:var(--dsw-alias-bg-layer-2,var(--border-subtle,#ffffff14))", part));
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
      /* 语言切换行（原文是链接，toText 洗完后成了「中文 | English」纯文本）直接跳过。 */
      if (/^(中文|简体中文|English|EN)\s*\|/i.test(line)) { continue; }
      /* 「Full Changelog: <长链接>」压成一行可点的「查看完整变更」。 */
      if (/^full changelog/i.test(line)) {
        const url = (/(https?:\/\/\S+)/.exec(line) || [])[1] || "";
        const wrapRow = node("div", "margin-top:14px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1,var(--border-subtle,#ffffff14))");
        if (url) {
          const a = document.createElement("a");
          a.href = url;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = "查看完整变更";
          a.style.cssText = "font-size:12.5px;color:var(--dsw-alias-state-business-primary,#4f7cff);text-decoration:none;cursor:pointer";
          wrapRow.appendChild(a);
        } else {
          wrapRow.appendChild(node("span", "font-size:12.5px;opacity:.7", "完整变更见该版本发行页"));
        }
        container.appendChild(wrapRow);
        list = null;
        continue;
      }
      if (line.indexOf("### ") === 0) {
        /* 三级标题：发布说明里常用它分组（如「体验优化 / 问题修复」），不能当正文原样显示。 */
        list = null;
        container.appendChild(node("div", "font-size:12.5px;font-weight:600;opacity:.9;margin:14px 0 6px", line.slice(4)));
        continue;
      }
      if (line.indexOf("## ") === 0) {
        list = null;
        container.appendChild(node("div", "font-size:13px;font-weight:600;margin:20px 0 8px", line.slice(3)));
        container.appendChild(node("div", "height:1px;background:var(--dsw-alias-border-l1,var(--border-subtle,#ffffff14));margin-bottom:10px"));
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
  /** 建一次外壳：遮罩、卡片、头、正文、底栏，并挂好关闭、键盘与底栏按钮。 */
  function buildOverlayShell() {
    const veil = node("div", "position:fixed;inset:0;background:rgba(0,0,0,.36);backdrop-filter:blur(3px);z-index:12000;display:flex;align-items:center;justify-content:center;padding:40px;opacity:0;transition:opacity .12s ease");
    veil.setAttribute("role", "dialog");
    veil.setAttribute("aria-modal", "true");
    veil.setAttribute("aria-label", "宿主更新说明");
    try { overlayPriorFocus = document.activeElement; } catch (e) { overlayPriorFocus = null; }
    veil.addEventListener("click", (event) => { if (event.target === veil) closeOverlay(); });

    const card = node("div", "width:min(760px,100%);height:53vh;max-height:53vh;display:flex;flex-direction:column;overflow:hidden;border-radius:16px;background:var(--dsw-alias-bg-overlay,var(--surface-raised,#1c1d20));color:var(--dsw-alias-label-primary,var(--text-primary,#eee));border:1px solid var(--dsw-alias-border-l1,var(--border-subtle,#ffffff14));box-shadow:0 32px 80px rgba(0,0,0,.5);font-size:14px;line-height:1.7");
    card.addEventListener("click", (event) => event.stopPropagation());

    const head = node("div", "display:flex;align-items:flex-start;gap:12px;padding:24px 28px 12px");
    const titles = node("div", "flex:1 1 auto;min-width:0");
    const titleRow = node("div", "display:flex;align-items:center;gap:10px;flex-wrap:wrap");
    titles.appendChild(titleRow);
    const meta = node("div", "margin-top:4px;font-size:12px;opacity:.6", "正在读取…");
    titles.appendChild(meta);
    /* 切换入口固定在 meta 之后；没有内容时整行隐藏，不留空白。 */
    const actionRow = node("div", "margin-top:6px;display:none;align-items:center;gap:8px;flex-wrap:wrap");
    titles.appendChild(actionRow);
    /* 发布说明有中英两段时，这里出现「中 / EN」切换；只有一段时整行隐藏。 */
    const langRow = node("div", "margin-top:6px;display:none;align-items:center;gap:6px");
    titles.appendChild(langRow);
    head.appendChild(titles);

    const close = node("button", "width:26px;height:26px;flex:0 0 auto;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;opacity:.55;cursor:pointer;font-size:16px;line-height:1", "×");
    close.type = "button";
    close.addEventListener("click", closeOverlay);
    head.appendChild(close);
    card.appendChild(head);

    /* 隐藏滚动条：滚动条一旦出现会把内容区挤窄，导致正文里的分隔线比底栏那条短一截——
       这正是「同样两条线宽度会变」的根因。滚轮/触控板照常滚动。 */
    const body = node("div", "padding:4px 28px 8px;overflow:auto;overscroll-behavior:contain;flex:1 1 auto;font-size:13.5px");
    body.id = PLUGIN_ID + "-notes";
    card.appendChild(body);

    /* 底栏不再自己画通栏线：改用一条与正文标题线同缩进（28px）的内线，卡片内所有线都是一套语言。 */
    const foot = node("div", "display:flex;align-items:center;gap:10px;padding:12px 28px;flex-wrap:nowrap;overflow:hidden");
    const cachedUpdate = readUpdate();
    const scanLine = node("span", "flex:1 1 auto;min-width:0;font-size:12px;opacity:.62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis", "上次检查：" + scannedLabel(cachedUpdate && cachedUpdate.checkedAt));
    const scanBtn = node("button", "height:28px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);background:transparent;color:inherit;font-size:12.5px;cursor:pointer;flex:0 0 auto;white-space:nowrap", "检查更新");
    const primary = node("button", "height:28px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-state-business-primary,#4f7cff);background:var(--dsw-alias-state-business-primary,#4f7cff);color:#fff;font-size:12.5px;font-weight:500;cursor:pointer;flex:0 0 auto;white-space:nowrap", "在浏览器打开");
    primary.type = "button";
    foot.appendChild(scanLine); foot.appendChild(scanBtn); foot.appendChild(primary);
    const footRule = node("div", "flex:0 0 auto;height:1px;background:var(--dsw-alias-border-l1,var(--border-subtle,#ffffff14));margin:0 28px");
    card.appendChild(footRule);
    card.appendChild(foot);

    veil.appendChild(card);
    document.body.appendChild(veil);
    overlay = veil;
    try { close.focus(); } catch (e) { /* ignore */ }
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => { veil.style.opacity = "1"; });

    const ui = {
      veil,
      card,
      body,
      titleRow,
      actionRow,
      langRow,
      meta,
      scanLine,
      scanBtn,
      primary,
      /* 每次渲染自增；异步回包对不上就丢弃，避免旧版本内容盖住新版本 */
      renderToken: 0,
      version: "",
      exact: undefined,
      target: "",
    };

    ui.paintScan = (result) => {
      if (!result) return;
      let text = "上次检查：" + scannedLabel(result.at);
      if (!result.ok) {
        text += " · 检查失败：" + String(result.error).slice(0, 60);
      } else if (upgradeTarget()) {
        text += " · 有新版本 " + upgradeTarget().version;
      } else if (previewTarget()) {
        text += " · 预览 " + previewTarget().version + "（" + stabilityLabel(previewTarget().version) + "）";
      } else if (result.version) {
        text += " · 已是最新（" + result.version + "）";
      }
      ui.scanLine.textContent = text;
    };

    ui.scanBtn.addEventListener("click", () => {
      if (ui.scanBtn.disabled) return;
      ui.scanBtn.disabled = true;
      ui.scanBtn.textContent = "检查中…";
      ui.scanLine.textContent = "正在检查最新版本…";
      checkLatest(true).then((result) => {
        if (overlay !== ui.veil) return;
        ui.scanBtn.disabled = false;
        ui.scanBtn.textContent = "检查更新";
        if (result.ok && !ui.exact && upgradeTarget() && upgradeTarget().version !== ui.target) { openOverlay(ui.version, ui.exact); return; }
        ui.paintScan(result);
      });
    });

    return ui;
  }

  /** 只换内容：标题、档位、切换入口、meta、正文、底栏状态，壳子不动。 */
  function renderOverlay(ui, version, exact) {
    const token = (ui.renderToken += 1);
    const up = upgradeTarget();
    const pv = previewTarget();
    const showingLatest = !exact && !!up && up.version !== version;
    const target = showingLatest ? up.version : version;
    ui.version = version || "";
    ui.exact = exact;
    ui.target = target || "";

    ui.titleRow.textContent = "";
    ui.titleRow.appendChild(node("div", "font-size:19px;font-weight:600", target ? "版本 " + target : "版本说明"));
    if (target) ui.titleRow.appendChild(pill(stabilityLabel(target), "muted"));

    /* 切换入口仍是两条链接，本轮只改渲染机制，不改入口形态。 */
    ui.actionRow.textContent = "";
    const showPreviewOffer = !!pv && pv.version !== target;
    /* 只要看的不是当前安装的版本，就给一条回到当前版的入口；带 exact 进去，否则又会被自动跳回新版。 */
    const showBack = !!runningVersion && !!target && target !== runningVersion;
    /* 看的是当前版时，新版本那一档同样要留入口，否则离开新版就再也回不去。 */
    const showUpgradeOffer = !!up && up.version !== target;
    if (showUpgradeOffer) {
      ui.actionRow.appendChild(pillAction(
        "新版本 " + up.version + " 说明",
        "link",
        () => openOverlay(up.version, true),
        "查看 " + up.version + " 的更新说明"
      ));
    }
    if (showPreviewOffer) {
      ui.actionRow.appendChild(pillAction(
        "预览 " + pv.version + " 说明",
        "link",
        () => openOverlay(pv.version, true),
        "查看 " + pv.version + " 的更新说明"
      ));
    }
    if (showBack) {
      ui.actionRow.appendChild(pillAction(
        "返回当前版 " + (runningVersion || "") + " 说明",
        "link",
        () => openOverlay(runningVersion, true),
        "回到当前安装版本的说明"
      ));
    }
    ui.actionRow.style.display = ui.actionRow.childNodes.length ? "flex" : "none";

    const uninstalled = !!(target && runningVersion && target !== runningVersion);
    const metaSuffix = uninstalled ? " · 未安装，更新需在宿主完成" : "";
    ui.meta.textContent = "正在读取…";
    /* 切换版本时不先清空正文：保留旧内容并降不透明度，新内容到了再替换，避免闪一下空白。 */
    ui.body.style.opacity = "0.55";

    let texts = null;
    const pickText = () => {
      const want = getConfig().notesLang === "en" ? "en" : "zh";
      if (texts && texts[want]) return { lang: want, text: texts[want] };
      const other = want === "zh" ? "en" : "zh";
      if (texts && texts[other]) return { lang: other, text: texts[other] };
      return { lang: want, text: "" };
    };
    const paintLang = () => {
      ui.langRow.textContent = "";
      const both = !!(texts && texts.zh && texts.en);
      ui.langRow.style.display = both ? "flex" : "none";
      if (!both) return;
      const cur = pickText().lang;
      [["zh", "中文"], ["en", "EN"]].forEach((pair) => {
        const key = pair[0];
        const on = cur === key;
        const btn = node("button", "height:22px;padding:0 8px;border-radius:6px;font-size:11.5px;cursor:pointer;background:transparent;border:1px solid " +
          (on ? "var(--dsw-alias-state-business-primary,#4f7cff)" : "var(--dsw-alias-border-l2,#ffffff1f)") + ";color:" +
          (on ? "var(--dsw-alias-state-business-primary,#4f7cff)" : "inherit"), pair[1]);
        btn.type = "button";
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.addEventListener("click", () => { update({ notesLang: key }); paintBody(); });
        ui.langRow.appendChild(btn);
      });
    };
    const paintBody = () => {
      ui.body.textContent = "";
      renderBody(ui.body, pickText().text);
      ui.body.style.opacity = "1";
      paintLang();
    };
    const applyValue = (value, fresh) => {
      if (token !== ui.renderToken) return;
      texts = value.texts || { zh: "", en: "" };
      ui.meta.textContent = (fresh ? "来自 GitHub 的发布说明" : "本地缓存") + (value.publishedAt ? " · " + new Date(value.publishedAt).toLocaleDateString("zh-CN") : "") + metaSuffix;
      ui.primary.onclick = () => { try { window.open(value.url, "_blank", "noopener"); } catch (e) { /* ignore */ } };
      paintBody();
    };

    const cached = readNotes();
    if (cached && cached.version === target && cached.texts && (cached.texts.zh || cached.texts.en)) {
      applyValue(cached, false);
    } else if (!ui.body.childNodes.length) {
      ui.body.appendChild(node("div", "opacity:.6", "正在读取…"));
    }
    if (!target) { ui.meta.textContent = "未识别宿主版本"; return; }

    /* 自动检查只刷新「上次检查」与最新版本状态；扫出新的未安装版时换成新版内容。 */
    checkLatest(false).then((result) => {
      if (token !== ui.renderToken) return;
      /* 只在用户没指定版本时自动跳到新版；用户点了「预览」「返回当前版」时不要把他弹回去。 */
      if (result.ok && !exact && upgradeTarget() && upgradeTarget().version !== target) { openOverlay(version, exact); return; }
      ui.paintScan(result);
    });

    fetchNotes(target).then((value) => {
      writeNotes(value);
      applyValue(value, true);
    }, (error) => {
      if (token !== ui.renderToken) return;
      if (!texts) {
        ui.meta.textContent = "读取失败";
        ui.body.textContent = "";
        ui.body.style.opacity = "1";
        ui.body.appendChild(node("div", "opacity:.75", "读取更新说明失败：" + (error && error.message ? error.message : String(error))));
      }
    });
  }

  function openOverlay(version, exact) {
    if (!overlayUi) overlayUi = buildOverlayShell();
    renderOverlay(overlayUi, version, exact);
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
      chip = node("button", "margin-left:auto;height:22px;display:inline-flex;align-items:center;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,var(--border-strong,#8886));background:transparent;color:inherit;font-size:11px;font-weight:500;cursor:pointer;flex:0 0 auto");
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
    /* 新版本提示由宿主在侧栏给出；胶囊只负责「看说明」，不再自己造提示。 */
    const newest = updateKind() === "upgrade";
    /* 有新版本时胶囊本身也用宿主的业务色，跟侧栏那个「新版本」提示同色系。 */
    if (newest) {
      chip.style.borderColor = "var(--dsw-alias-state-business-primary,#4f7cff)";
      chip.style.color = "var(--dsw-alias-state-business-primary,#4f7cff)";
    } else {
      chip.style.borderColor = "";
      chip.style.color = "";
    }
    chip.title = version ? "当前版本 " + version + "：查看更新说明" : "查看版本更新说明";
  }
  let observer = null;
  let chipMissAt = 0;
  function ensureChip() {
    if (!getConfig().showVersion) { removeChip(); return; }
    const host = brandRow();
    if (!host) {
      /* 宿主改类名或结构变化时，胶囊会静默消失；留一条诊断便于定位（一分钟最多一条）。 */
      if (Date.now() - chipMissAt > 60000) {
        chipMissAt = Date.now();
        diag("chip.miss");
      }
      return;
    }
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
    warn: { fontSize: "11.5px", lineHeight: "17px", color: "var(--dsw-alias-state-warn-primary, #c98a00)" },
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
    const [pickError, setPickError] = React.useState("");
    const [diagOpen, setDiagOpen] = React.useState(false);
    const [diagData, setDiagData] = React.useState("");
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
            else setPickError("图片处理失败，请换一张图片再试");
          } catch (e) {
            setPickError("图片处理失败：" + String((e && e.message) || e));
          }
          setBusy("");
        };
        im.onerror = function () { setBusy(""); setPickError("这张图片无法读取，请换一张"); };
        im.src = reader.result;
      };
      reader.onerror = function () { setBusy(""); setPickError("读取文件失败，请重试"); };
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
    const seg = (value, options, key) => h(Seg, { value: value, options: options, onChange: function (v) { var patch = {}; patch[key] = v; update(patch); } });

    return h("div", { style: S.page },

      /* 写盘失败必须让人看见：否则界面改了、刷新又回去，看起来就是「功能坏了」。 */
      writeFailed()
        ? h("div", { style: S.warn }, "保存失败：" + writeFailed() + "。多半是浏览器存储已满，请清除一张图片或换更小的图后重试。")
        : null,

      h("div", { style: S.groupTitle }, "品牌"),
      h("div", { style: S.grid },
        h(Row, { label: "品牌位" }),
        seg(cfg.brandEnabled, [{ value: true, label: "启用" }, { value: false, label: "停用" }], "brandEnabled"),
        h(Row, { label: "文字" }),
        h("div", { style: S.body },
          h("input", {
            type: "text", value: cfg.text, placeholder: "留空则使用宿主默认品牌",
            style: S.input, "aria-label": "品牌文字",
            onChange: function (e) { update({ text: e.target.value }); }
          })
        ),
        state.active ? null : h(Row, { label: "" }),
        state.active ? null : h("div", { style: S.hint }, "图片优先于文字：两者都填只显示图片。"),
        h(Row, { label: "深色主题" }),
        imageRow("dark"),
        h(Row, { label: "浅色主题" }),
        imageRow("light"),
        h(Row, { label: "填充" }),
        seg(cfg.imgFit, [{ value: "contain", label: "完整" }, { value: "fill", label: "拉伸" }, { value: "cover", label: "等比满铺" }], "imgFit"),
        state.active ? null : h(Row, { label: "" }),
        state.active ? null : h("div", { style: S.hint }, "只填一张时两个主题共用；填充依赖宽度，宽度为自动时按高度等比缩放。")
      ),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "排版"),
      h("div", { style: S.grid },
        h(Row, { label: "字体" }),
        seg(cfg.fontFamily, [{ value: "host", label: "跟随宿主" }, { value: "sans", label: "无衬线" }, { value: "serif", label: "衬线" }, { value: "mono", label: "等宽" }], "fontFamily"),
        h(Row, { label: "字重" }),
        h("div", { style: S.body },
          seg(cfg.fontWeight, [{ value: 400, label: "常规" }, { value: 600, label: "半粗" }, { value: 700, label: "粗体" }], "fontWeight"),
          h("button", {
            type: "button", style: cfg.italic ? S.btnOn : S.btn,
            onClick: function () { update({ italic: !cfg.italic }); }
          }, "斜体")
        ),
        h(Row, { label: "高度" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 12, max: MAX_HEIGHT, step: 1, value: cfg.height, style: S.slider,
            "aria-label": "高度",
            onChange: function (e) { update({ height: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.height + " px")
        ),
        h(Row, { label: "宽度" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 0, max: MAX_WIDTH, step: 4, value: cfg.width, style: S.slider,
            "aria-label": "宽度",
            onChange: function (e) { update({ width: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.width > 0 ? cfg.width + " px" : "自动")
        ),
        h(Row, { label: "对齐" }),
        seg(cfg.align, [{ value: "left", label: "左" }, { value: "center", label: "中" }, { value: "right", label: "右" }], "align"),
        h(Row, { label: "间距" }),
        h("div", { style: S.body },
          h("input", {
            type: "range", min: 0, max: 80, step: 1, value: cfg.gap, style: S.slider,
            "aria-label": "与鲸鱼的间距",
            onChange: function (e) { update({ gap: Number(e.target.value) }); }
          }),
          h("span", { style: S.value }, cfg.gap + " px")
        )
      ),
      h("div", { style: S.hint }, "「宽度」是品牌位占用的横向区域，0–200 px，默认 180 px；拉到 0 为自动、按内容收缩，此时对齐看不出差别。"),
      h("div", { style: S.preview }, previewPane(true), previewPane(false)),
      h("div", { style: S.hint }, state.active
        ? "预览：左为深色主题、右为浅色主题，改动立即生效。"
        : "当前未填内容，界面用宿主默认品牌；预览为近似呈现，实际字形由宿主绘制。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "版本"),
      h("div", { style: S.grid },
        h(Row, { label: "版本胶囊" }),
        seg(cfg.showVersion, [{ value: true, label: "显示" }, { value: false, label: "隐藏" }], "showVersion"),
        h(Row, { label: "胶囊文字" }),
        seg(cfg.chipFull, [{ value: true, label: "全称" }, { value: false, label: "尾段" }], "chipFull"),
        h(Row, { label: "说明语言" }),
        seg(cfg.notesLang, [{ value: "zh", label: "中文" }, { value: "en", label: "EN" }], "notesLang"),
        h(Row, { label: "更新说明" }),
        h("div", { style: S.body },
          h("button", {
            type: "button", style: S.btn,
            onClick: function () { openOverlay(runningVersion); }
          }, "查看更新说明")
        )
      ),
      h("div", { style: S.hint }, "胶囊默认显示宿主版本号全称（如 0.3.0-rc.4），可切到尾段（如 rc.4）。点开时：若有更高且稳定度不低于当前的新版，先展示新版说明并在来源行标明「未安装」；若新版稳定度更低（如 rc → alpha），正文仍显示当前版，另有「预览 X 说明」链接可手动切过去。说明来自 GitHub Releases，读一次后缓存在本机。当前版本：" + (runningVersion || "未识别") + "。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "插件搜索"),
      h("div", { style: S.grid },
        h(Row, { label: "搜索页签" }),
        seg(cfg.showSearchTab, [{ value: true, label: "显示" }, { value: false, label: "隐藏" }], "showSearchTab")
      ),
      h("div", { style: S.hint }, "显示时「设置 → 插件」页签栏多一个「插件搜索」：筛选、按状态排序、查看子插件、启停与卸载，也可直接跳到插件详情页安装或更新。"),

      h("div", { style: S.divider }),

      h("div", { style: S.groupTitle }, "诊断"),
      h("div", { style: S.grid },
        h(Row, { label: "插件版本" }),
        h("div", { style: S.body }, h("code", { style: S.code }, PLUGIN_VERSION)),
        h(Row, { label: "宿主版本" }),
        h("div", { style: S.body }, h("code", { style: S.code }, runningVersion || "未识别")),
        h(Row, { label: "事件记录" }),
        h("div", { style: S.body },
          h("button", {
            type: "button", style: S.btn,
            onClick: function () {
              var next = !diagOpen;
              setDiagOpen(next);
              if (next) setDiagData(JSON.stringify(readDiag().slice(-10), null, 1));
            }
          }, diagOpen ? "收起" : "查看最近事件"),
          h("button", {
            type: "button", style: S.btn,
            onClick: function () { clearDiag(); setDiagData(""); setDiagOpen(false); }
          }, "清空")
        )
      ),
      diagOpen
        ? h("pre", { style: Object.assign({}, S.code, { whiteSpace: "pre-wrap", maxHeight: "220px", overflow: "auto", margin: 0 }) }, diagData || "（暂无记录）")
        : null,
      h("div", { style: S.hint }, "诊断只记事件名、布尔值与错误信息，不记品牌文字与图片；「恢复宿主默认」会一并清掉。"),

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



  function SearchTab(props) {
    const pageProps = props || {};
    const openPackage = typeof pageProps.openPackage === "function" ? pageProps.openPackage : null;
    const [data, setData] = React.useState(null);
    const [query, setQuery] = React.useState("");
    const [note, setNote] = React.useState("");
    const [open, setOpen] = React.useState({});
    const [busy, setBusy] = React.useState("");
    const [arm, setArm] = React.useState("");
    const [message, setMessage] = React.useState("");
    const [scope, setScope] = React.useState("all");
    const [order, setOrder] = React.useState("name");

    const pm = () => remoteService("remote.pluginManager");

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
    const bundleTitle = (b) => localizedText((b.meta || {}).title) || b.name || "未命名";
    /* 依次套用：关键词 → 范围（全部 / 仅已启用）→ 排序（名称 / 状态）。 */
    const list = all ? all
      .filter((b) => (needle ? bundleText(b).indexOf(needle) >= 0 : true))
      .filter((b) => (scope === "enabled" ? !!b.enabled : true))
      .sort((a, b) => {
        if (order === "state") {
          const da = a.enabled ? 0 : 1;
          const db = b.enabled ? 0 : 1;
          if (da !== db) return da - db;
        }
        return bundleTitle(a).localeCompare(bundleTitle(b), "zh-Hans-CN");
      })
      : [];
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
            : h("div", { style: { width: "28px", height: "28px", borderRadius: "7px", background: "var(--dsw-alias-bg-layer-2, #ffffff14)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "12px", fontWeight: 600, flex: "0 0 auto" } }, initial),
          h("div", { style: { display: "flex", flexDirection: "column", minWidth: 0 } },
            h("span", { style: { fontSize: "13px", fontWeight: 600 } }, bundleTitle(b)),
            h("code", { style: S.code }, b.name || "")
          ),
          h("span", { style: S.badge }, b.enabled ? "已启用" : "未启用"),
          b.version ? h("span", { style: S.badge }, "v" + b.version) : null,
          h("div", { style: { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "6px", flex: "0 0 auto" } },
            openPackage ? h("button", {
              type: "button", style: S.btn, title: "在插件详情页打开（安装、更新、配置都在那边）",
              onClick: function () { try { openPackage(b.name); } catch (e) { setMessage("打开详情失败：" + String(e && e.message ? e.message : e)); } }
            }, b.installed ? "详情" : "去安装") : null,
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
          type: "search", value: query, placeholder: "按名称、模块名或描述筛选…",
          style: Object.assign({}, S.input, { maxWidth: "480px" }),
          onChange: (e) => setQuery(e.target.value),
          onKeyDown: (e) => { if (e.key === "Escape") setQuery(""); },
          "aria-label": "按名称、模块名或描述筛选插件"
        }),
        h(Seg, {
          value: scope,
          options: [
            { value: "all", label: "全部" },
            { value: "enabled", label: "仅已启用" }
          ],
          onChange: (v) => setScope(v)
        }),
        h(Seg, {
          value: order,
          options: [
            { value: "name", label: "按名称" },
            { value: "state", label: "按状态" }
          ],
          onChange: (v) => setOrder(v)
        }),
        h("span", { style: S.value }, all ? list.length + " / " + all.length + " 个组合包" : "")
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
            if (want === registered) return;
            /* 只在状态翻转时记一条：拖滑块会连续触发 emit，逐次落盘没有必要。 */
            diag("brand.sync", { want: want, registered: registered });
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

        /* 兜底：槽声明或组件渲染的时机不稳时，前几秒多次重试；id 收着，卸载时一并清掉，避免残留定时器。 */
        const brandTimers = [300, 800, 1500, 2500, 4000].map(function (ms) {
          return setTimeout(function () { if (brandSync) brandSync(); }, ms);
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
        /* 新版本提示独立于说明缓存：按 6 小时 TTL 检查一次，否则命中缓存时永远发现不了新版。 */
        setTimeout(() => { checkLatest(false); }, 2400);

        if (typeof ctx.effect === "function") {
          ctx.effect(() => () => {
            timers.forEach(clearTimeout);
            brandTimers.forEach(clearTimeout);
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
