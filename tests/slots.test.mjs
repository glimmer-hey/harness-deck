import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 插槽注册的静态回归测试。
 * 起因：1.4.0 合并两个插件时，`Brand` 组件的函数体整个丢了，只剩 `register({...}, Brand)` 这处引用，
 * 运行时抛 `Brand is not defined` 被 try/catch 吞掉，表现是「设置页能改，侧栏毫无反应」。
 * 这里把「注册用的组件必须在本文件里有定义」变成机器可查的约束。
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = readFileSync(join(root, "client.js"), "utf8");

/** 解析所有 `slots.register({...}, 组件)` 的第二个实参。 */
function registeredComponents() {
  const names = new Set();
  const re = /slots\.register\(\s*\{[\s\S]*?\}\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g;
  let m;
  while ((m = re.exec(src))) names.add(m[1]);
  return [...names];
}

const defined = (name) =>
  new RegExp(`function ${name}\\(`).test(src) || new RegExp(`const ${name}\\s*=`).test(src);

test("每个注册到插槽的组件都在本文件里有定义", () => {
  const names = registeredComponents();
  assert.ok(names.length >= 2, `未解析到插槽组件（实际 ${names.length} 个），检查解析规则是否跟源码脱节`);
  const missing = names.filter((n) => !defined(n));
  assert.deepEqual(missing, [], `被注册但未定义的组件: ${missing.join(", ")}`);
});

test("品牌位与搜索页签的组件都在场", () => {
  for (const name of ["Brand", "SearchTab", "Settings"]) {
    assert.ok(defined(name), `缺少组件 ${name}`);
  }
});

test("注册回调里的异常会留下诊断记录", () => {
  // 允许 catch 但必须记录：没有 diag 的静默 catch 会让同类问题再次变成「没反应」。
  const catches = src.match(/catch \(e\) \{[\s\S]{0,200}?\}/g) || [];
  const silent = catches.filter((c) => /register failed/.test(c) && !/diag\(/.test(c));
  assert.deepEqual(silent, [], "注册失败的 catch 必须同时写 diag 记录");
});
