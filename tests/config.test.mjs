import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

/**
 * 配置读取的回归测试：隔离 client.js 里「常量 + clamp/normalize/getConfig/flush」那一段真实源码，
 * 在 vm 里跑一遍，验证升级不清空个人设置，坏数据仍回默认。
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = readFileSync(join(root, "client.js"), "utf8");
const consts = src.slice(src.indexOf("const PLUGIN_ID"), src.indexOf("const FONTS"))
  .replace(/\/\*\*[\s\S]*?\*\//g, "");
const body = src.slice(src.indexOf("const clamp = (v, lo, hi)"), src.indexOf("function update(patch)"));
assert.ok(consts && body, "配置段落定位失败，client.js 结构可能已变");

/** 每个场景重新加载一次，模拟一次真实的页面启动（cache 是模块级，只活一轮）。 */
function boot(savedValue) {
  const store = new Map();
  if (savedValue !== undefined) store.set("harness-deck.config", savedValue);
  const sandbox = {
    window: {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
      }
    },
    setTimeout,
    clearTimeout,
    listeners: new Set(),
    FONTS: { host: "inherit" },
    FITS: ["contain"],
    ALIGNS: ["left"],
    MAX_WIDTH: 200,
    DEFAULT_WIDTH: 180,
    MAX_HEIGHT: 24,
    DEFAULT_HEIGHT: 22,
    emit: () => {}
  };
  const ctx = vm.createContext(sandbox);
  new vm.Script(consts + "\n" + body + "\nthis.__getConfig = getConfig;", { filename: "config-slice.js" })
    .runInContext(ctx);
  return { cfg: ctx.__getConfig(), store };
}

test("上一版留下的设置被沿用，只把版本标记推到当前版本", () => {
  const { cfg, store } = boot(JSON.stringify({
    __version: "1.4.0",
    text: "我的品牌",
    fontWeight: 700,
    showVersion: false,
    showSearchTab: false,
    brandEnabled: true,
    darkImg: "data:image/png;base64,AAA"
  }));
  assert.equal(cfg.text, "我的品牌");
  assert.equal(cfg.darkImg, "data:image/png;base64,AAA");
  assert.equal(cfg.showVersion, false);
  assert.equal(cfg.showSearchTab, false);
  const saved = JSON.parse(store.get("harness-deck.config"));
  const version = /const PLUGIN_VERSION = "([^"]+)"/.exec(src)[1];
  assert.equal(saved.__version, version);
});

test("坏 JSON 回默认，不抛错", () => {
  const { cfg } = boot("{不是 JSON");
  assert.equal(cfg.text, "");
  assert.equal(cfg.showVersion, true);
});

test("默认值：对齐居中、间距 0", () => {
  const { cfg } = boot(undefined);
  assert.equal(cfg.align, "center", "对齐默认应为中");
  assert.equal(cfg.gap, 0, "间距默认应为 0");
});

test("非对象的 JSON（数组）被忽略", () => {
  const { cfg } = boot("[1,2,3]");
  assert.equal(cfg.text, "");
  assert.equal(cfg.showVersion, true);
});

test("单个字段有坏值时逐项回退", () => {
  const { cfg } = boot(JSON.stringify({ __version: "1.4.1", fontWeight: 12345, imgFit: "怪值", width: 9999 }));
  assert.equal(cfg.fontWeight, 600);
  assert.equal(cfg.imgFit, "contain");
  assert.equal(cfg.width, 200);
});

test("首次启动不额外写盘", () => {
  const { store } = boot(undefined);
  assert.equal(store.has("harness-deck.config"), false);
});
