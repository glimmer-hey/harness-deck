import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `engines.harness`（宿主版本声明）的回归测试。
 * 起因：1.4.2 的上界写成 `<0.3.0-rc.4`，而实测基线恰恰是 `0.3.0-rc.4`，声明把自己排除在外却没人发现。
 * 这里只实现本项目用到的比较子集（>=、>、<=、<、||），足够守住这条声明。
 *
 * 宿主真正的判定在 app-boot 的 satisfies()：
 * `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`。
 * includePrerelease 打开后预发布版直接参与比较，所以上界写 `<0.5.0-0` 就能放行 `0.4.0-rc.1` 这类预发布，
 * 不需要再补一段 `>=0.4.0-rc.1` 的子句（实测 semver 7.8.6：0.4.0-rc.1 命中、0.5.0-alpha.1 不命中）。
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const pkgKey = Object.keys(pkg.engines || {}).find((k) => /harness$/.test(k)) || Object.keys(pkg.engines || {})[0];
const range = pkg.engines[pkgKey];

function parse(v) {
  const [core, pre = ""] = v.split("-");
  return { nums: core.split(".").map(Number), pre };
}

/** 返回 -1 / 0 / 1；预发布版小于同号正式版。 */
function compareVer(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === "") return 1;
  if (pb.pre === "") return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

function satisfies(version, rng) {
  return rng.split("||").some((part) => {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    return tokens.every((token) => {
      const m = /^(>=|<=|>|<)?(.+)$/.exec(token);
      const [, op = ">=", ver] = m;
      const c = compareVer(version, ver);
      if (op === ">=") return c >= 0;
      if (op === ">") return c > 0;
      if (op === "<=") return c <= 0;
      if (op === "<") return c < 0;
      return true;
    });
  });
}

test("声明了宿主版本范围", () => {
  assert.equal(typeof range, "string", "package.json 缺少 engines 里的宿主版本范围");
  assert.ok(/>=\s*0\.2\.2-rc\.1/.test(range), `下界应为 >=0.2.2-rc.1，实际 ${range}`);
});

test("覆盖实测基线 0.3.0-rc.4", () => {
  assert.ok(satisfies("0.3.0-rc.4", range), `声明 ${range} 未覆盖实测基线 0.3.0-rc.4`);
});

test("覆盖实测基线 0.4.0-rc.1", () => {
  assert.ok(satisfies("0.4.0-rc.1", range), `声明 ${range} 未覆盖实测基线 0.4.0-rc.1`);
});

test("上界排除 0.5.0 及其预发布", () => {
  assert.ok(!satisfies("0.5.0-alpha.1", range), `声明 ${range} 不该放行未实测的 0.5.0 预发布`);
  assert.ok(!satisfies("0.5.0", range), `声明 ${range} 不该覆盖未验证的 0.5.0`);
});

test("0.2.0 / 0.2.1 不在声明内", () => {
  for (const v of ["0.2.0", "0.2.1"]) {
    assert.ok(!satisfies(v, range), `声明 ${range} 不该覆盖缺少 settings.section 插槽的 ${v}`);
  }
});
