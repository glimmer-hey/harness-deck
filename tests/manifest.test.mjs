import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import vm from "node:vm";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (name) => readFileSync(join(root, name), "utf8");
const pkg = JSON.parse(read("package.json"));

/** 找出声明 client 与 bundle 的顶层容器字段（字段名由宿主约定，不写死）。 */
function container() {
  const hit = Object.entries(pkg).find(
    ([, v]) => v && typeof v === "object" && v.client && v.bundle
  );
  assert.ok(hit, "manifest 缺少同时含 client 与 bundle 的顶层字段");
  return hit[1];
}

test("manifest 声明了 client 与 bundle", () => {
  const c = container();
  assert.equal(c.client.platform, "web");
  assert.equal(c.bundle.patch, "./cordis.patch.yml");
});

test("bundle patch 文件存在且可解析出 insert 行", () => {
  const patch = join(root, container().bundle.patch);
  assert.ok(existsSync(patch), "cordis.patch.yml 不存在");
  const text = readFileSync(patch, "utf8");
  assert.match(text, /insert:/, "patch 缺少 insert");
  assert.ok(text.includes(pkg.name), "patch 未引用包名");
});

test("exports 指向的文件都存在", () => {
  const targets = Object.values(pkg.exports)
    .map((v) => (typeof v === "string" ? v : v.default))
    .filter((v) => typeof v === "string" && !v.includes("*"));
  for (const t of targets) {
    assert.ok(existsSync(join(root, t)), `exports 目标缺失: ${t}`);
  }
});

test("files 列表里的每项都能找到文件", () => {
  const glob = createRequire(import.meta.url)("node:fs").readdirSync;
  for (const entry of pkg.files) {
    if (entry.includes("*")) {
      const dir = entry.split("/")[0];
      const suffix = entry.split("*")[1] || "";
      const names = glob(join(root, dir));
      assert.ok(names.some((n) => n.endsWith(suffix)), `files 通配项无匹配: ${entry}`);
    } else {
      assert.ok(existsSync(join(root, entry)), `files 声明缺失: ${entry}`);
    }
  }
});

test("client.js 语法可编译", () => {
  assert.doesNotThrow(() => new vm.Script(read("client.js"), { filename: "client.js" }));
});

test("版本号与 CHANGELOG 一致", () => {
  assert.ok(read("CHANGELOG.md").includes(`## [${pkg.version}]`), "CHANGELOG 缺少当前版本段");
});

test("client.js 的 PLUGIN_VERSION 与 package.json 一致", () => {
  const m = /const PLUGIN_VERSION = "([^"]+)"/.exec(read("client.js"));
  assert.ok(m, "client.js 缺少 PLUGIN_VERSION 常量");
  assert.equal(m[1], pkg.version, "发版时需同步 client.js 的 PLUGIN_VERSION");
});

test("client.js 的 PLUGIN_ID 与包名一致", () => {
  const m = /const PLUGIN_ID = "([^"]+)"/.exec(read("client.js"));
  assert.ok(m, "client.js 缺少 PLUGIN_ID 常量");
  assert.equal(m[1], pkg.name, "宿主按包名加载模块，PLUGIN_ID 必须等于包名");
});
