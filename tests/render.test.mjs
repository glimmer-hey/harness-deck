import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

/**
 * 渲染冒烟测试：在 vm 里把 client.js 真正跑起来——加载模块、执行 apply、触发插槽注入与注册，
 * 再把注册到的组件递归渲染一遍。目的是让「引用了不存在的组件/函数」这类错误在测试里就炸，
 * 而不是等到用户在界面上发现「设置了没反应」。1.4.0 的 `Brand is not defined` 属此类。
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = readFileSync(join(root, "client.js"), "utf8");

function makeReact(calls, opts = {}) {
  const react = {
    Fragment: "Fragment",
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(init) {
      return [typeof init === "function" ? init() : init, function () {}];
    },
    useEffect(fn) {
      if (opts.runEffects && typeof fn === "function") fn();
    },
    useLayoutEffect() {},
    useRef(value) {
      return { current: value };
    },
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useSyncExternalStore(_sub, getSnapshot) {
      return getSnapshot();
    }
  };
  calls.react = react;
  return react;
}

function boot(opts = {}) {
  const store = new Map();
  const calls = { injected: [], registered: [], fetched: [] };
  const doc = {
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: { setAttribute() {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, getContext: () => ({ clearRect() {}, drawImage() {} }) }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn) => { if (typeof fn === "function") calls.timer = fn; return 0; },
    clearTimeout() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    fetch: () => { calls.fetched.push(1); return Promise.resolve({ ok: false, json: () => Promise.resolve({}) }); },
    document: doc
  };
  win.window = win;

  let factory = null;
  win.__ModuleLoader__ = {
    load(spec) {
      factory = spec.factory;
    }
  };

  const sandbox = {
    window: win,
    document: doc,
    navigator: { userAgent: "node-test" },
    location: { href: "http://127.0.0.1/" },
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    fetch: win.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    Image: class { set src(_v) {} },
    FileReader: class {},
    Date
  };
  const ctxVm = vm.createContext(sandbox);
  new vm.Script(src, { filename: "client.js" }).runInContext(ctxVm);
  assert.ok(factory, "client.js 未调用 __ModuleLoader__.load");

  const React = makeReact(calls, opts);
  const exports = factory((name) => {
    if (name === "react") return React;
    throw new Error(`未知模块: ${name}`);
  });
  assert.equal(typeof exports.apply, "function", "模块没有导出 apply");

  const fakeCtx = {
    get: opts.get || (() => null),
    remote: {},
    slots: {
      inject(key, cb) {
        calls.injected.push(key);
        const dispose = cb();
        assert.equal(typeof dispose, "function", `插槽 ${key} 的注入回调没有返回 disposer`);
        return () => {};
      },
      register(options, component) {
        calls.registered.push({ key: options.name, component });
        return () => {};
      }
    },
    effect() {}
  };
  exports.apply(fakeCtx);
  return { calls, store, React };
}

/** 递归渲染组件树，把函数型 type 真的调用一遍。 */
function renderAll(node, React, depth = 0) {
  if (node === null || node === undefined || depth > 12) return 0;
  if (Array.isArray(node)) return node.reduce((n, child) => n + renderAll(child, React, depth), 0);
  if (typeof node !== "object") return 0;
  let count = 1;
  if (typeof node.type === "function") {
    const out = node.type(node.props || {});
    count += renderAll(out, React, depth + 1);
  } else {
    count += renderAll(node.children, React, depth + 1);
  }
  return count;
}

test("apply 会注入品牌位、设置页与搜索页签三个插槽", () => {
  const { calls } = boot();
  for (const key of ["sidebar.brand.name", "settings.section", "plugins.tab"]) {
    assert.ok(calls.injected.includes(key), `未注入插槽 ${key}`);
  }
});

test("注册进去的组件能被真正渲染，不抛未定义错误", () => {
  const { calls, React } = boot();
  assert.ok(calls.registered.length >= 2, `注册数量异常: ${calls.registered.length}`);
  for (const { key, component } of calls.registered) {
    assert.equal(typeof component, "function", `插槽 ${key} 注册的不是组件`);
    assert.doesNotThrow(() => renderAll(React.createElement(component, {}), React), `渲染 ${key} 的组件时抛错`);
  }
});

/**
 * 0.4 起关联服务键改用冒号（`remote:pluginManager`），运行时把旧的 `remote.pluginManager`
 * 归一化成冒号形式，但官方说明这是过渡兼容、后续破坏性发布会移除。这里按「兼容层已删」的宿主搭一个
 * 只认冒号、别的键直接抛的 ctx：插件若还从点号键起步，就取不到服务、页签落在「不可用」。
 */
test("0.4 的冒号服务键下仍能取到插件管理器并查询组合包", async () => {
  const stub = {
    calls: [],
    listBundles(arg) {
      stub.calls.push(["listBundles", arg]);
      return Promise.resolve({ ok: true, value: [{ name: "harness-deck", installed: true, enabled: true, rows: [] }] });
    },
    listPlugins() {
      stub.calls.push(["listPlugins"]);
      return Promise.resolve({ ok: true, value: [] });
    }
  };
  const get = (key) => {
    if (key !== "remote:pluginManager") throw new Error(`未知服务: ${key}`);
    return stub;
  };

  const { calls, React } = boot({ get, runEffects: true });
  const tab = calls.registered.find((item) => item.key === "plugins.tab");
  assert.ok(tab, "未注册插件页搜索页签");
  renderAll(React.createElement(tab.component, {}), React);
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(
    stub.calls.some((entry) => entry[0] === "listBundles"),
    "搜索页签没有向插件管理器查询组合包：冒号服务键没被优先尝试"
  );
});
