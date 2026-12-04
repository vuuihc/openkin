import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const RAW = readFileSync(
  existsSync("boot-failed.html") ? "boot-failed.html" : "desktop/boot-failed.html",
  "utf8",
);

describe("the boot failure page", () => {
  it("failure page loads nothing", () => {
    for (const forbidden of ["http://", "https://", "<link", "<img", "<script src", "url("]) {
      assert.equal(RAW.includes(forbidden), false, `the page references ${forbidden}`);
    }
    assert.match(RAW, /default-src 'none'/, "the CSP does not deny every source by default");
  });

  it("failure page writes only textContent", () => {
    for (const forbidden of ["innerHTML", "insertAdjacentHTML", "document.write"]) {
      assert.equal(RAW.includes(forbidden), false, `the page writes markup with ${forbidden}`);
    }
    assert.match(RAW, /textContent/, "the page never writes its sentences at all");
    assert.match(
      RAW,
      /document\.documentElement\.lang/,
      "the page never declares the language it was handed",
    );
  });

  it("failure page has no motion", () => {
    assert.equal(RAW.includes("@keyframes"), false, "the terminal page has a keyframe animation");
    assert.equal(/\banimation\s*:/.test(RAW), false, "the terminal page animates");
  });

  it("failure page is never blank", () => {
    assert.ok(RAW.includes("Kin 守护进程没有启动。"), "the fallback state line is missing");
    assert.ok(
      RAW.includes("重启 Kin，或在菜单栏的 Kin 菜单里点 Start daemon。"),
      "the fallback action line is missing",
    );
  });
});
