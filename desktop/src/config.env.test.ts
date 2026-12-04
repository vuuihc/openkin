import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DAEMON_PORT,
  STATE_DIR,
  TOKEN_PATH,
  resolveDaemonPort,
  resolveStateDir,
  resolveUserDataDir,
} from "./config.ts";

describe("the shell's daemon coordinates", () => {
  it("defaults are today's values when the environment is unset", () => {
    assert.equal(resolveDaemonPort({}), 7777);
    assert.equal(resolveStateDir({}, "/home/owner"), join("/home/owner", ".kin"));
    assert.equal(
      join(resolveStateDir({}, "/home/owner"), "token"),
      join("/home/owner", ".kin", "token"),
    );
    assert.equal(DAEMON_PORT, resolveDaemonPort(process.env));
    assert.equal(STATE_DIR, resolveStateDir(process.env, homedir()));
    assert.equal(TOKEN_PATH, join(STATE_DIR, "token"));
  });

  it("honours KIN_PORT and KIN_STATE_DIR", () => {
    assert.equal(resolveDaemonPort({ KIN_PORT: "7801" }), 7801);
    assert.equal(
      resolveStateDir({ KIN_STATE_DIR: "/tmp/kin-isolated" }, "/home/owner"),
      "/tmp/kin-isolated",
    );
    assert.equal(resolveDaemonPort({ KIN_PORT: "1" }), 1);
    assert.equal(resolveDaemonPort({ KIN_PORT: "65535" }), 65535);
  });

  it("trims KIN_STATE_DIR the way the daemon does", () => {
    assert.equal(
      resolveStateDir({ KIN_STATE_DIR: " /tmp/kin-isolated " }, "/home/owner"),
      "/tmp/kin-isolated",
    );
    assert.equal(
      resolveStateDir({ KIN_STATE_DIR: "\t\n" }, "/home/owner"),
      join("/home/owner", ".kin"),
    );
  });

  it("falls back to 7777 when KIN_PORT is not a port", () => {
    for (const raw of ["", "abc", "0", "65536", "-1", "80.5", " 7801"]) {
      assert.equal(resolveDaemonPort({ KIN_PORT: raw }), 7777, `KIN_PORT=${JSON.stringify(raw)}`);
    }
  });

  it("honours KIN_DESKTOP_USER_DATA and yields null when unset", () => {
    assert.equal(resolveUserDataDir({}), null);
    assert.equal(resolveUserDataDir({ KIN_DESKTOP_USER_DATA: "" }), null);
    assert.equal(
      resolveUserDataDir({ KIN_DESKTOP_USER_DATA: "/tmp/kin-desktop-profile" }),
      "/tmp/kin-desktop-profile",
    );
  });
});
