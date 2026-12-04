import test from "node:test";
import assert from "node:assert/strict";
import worker, { RelayRoom, credentialCookie, decodeCredential, readCredentialCookie } from "./relay.js";

const ROOM = "a".repeat(64);
const KEY = "b".repeat(64);
const BASE = "https://relay.example.test";
const NAV = { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" };
const CORS = { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors" };

function recordingEnv(handler) {
  const seen = [];
  return {
    seen,
    RELAY_ROOM: {
      idFromName: (name) => `room-id:${name}`,
      get: (id) => ({
        async fetch(request) {
          seen.push({ id, url: new URL(request.url), request });
          return handler ? handler(request) : new Response("served", { status: 200 });
        },
      }),
    },
  };
}

const keyedEnv = () => recordingEnv((req) =>
  new URL(req.url).searchParams.get("key") === KEY
    ? new Response("served", { status: 200 })
    : new Response('{"error":"unauthorized"}', { status: 401 }));

function liveEnv(reply = { status: 200 }) {
  const stored = new Map([["relay-key", KEY]]);
  const room = new RelayRoom({
    storage: { get: async (k) => stored.get(k), put: async (k, v) => stored.set(k, v) },
  });
  const daemon = {
    readyState: 1,
    send(raw) {
      const frame = JSON.parse(raw);
      if (frame.kind === "request") {
        queueMicrotask(() => room.onDaemonMessage(
          { data: JSON.stringify({ v: 2, kind: "response", data: { id: frame.data.id, ...reply } }) },
          daemon,
        ));
      }
    },
  };
  room.daemon = daemon;
  return { RELAY_ROOM: { idFromName: (name) => name, get: () => room } };
}

const send = (env, path, headers = {}) => worker.fetch(new Request(`${BASE}${path}`, { headers }), env);
const param = (env, name) => env.seen[0].url.searchParams.get(name);

test("relay module parses and exports a Durable Object", () => {
  assert.equal(typeof RelayRoom, "function");
});

test("invalid room requests fail before Durable Object lookup", async () => {
  const env = { RELAY_ROOM: { idFromName() { throw new Error("must not be called"); } } };
  assert.equal((await send(env, "/")).status, 400);
});

test("an opened relay link teaches the browser the cookie", async () => {
  const env = recordingEnv();
  const res = await send(env, `/inbox?room=${ROOM}&key=${KEY}`, NAV);
  assert.equal(res.status, 200);
  assert.equal(param(env, "room"), ROOM);
  assert.equal(param(env, "key"), KEY);
  const cookie = res.headers.get("Set-Cookie");
  assert.ok(cookie, "a navigation should hand the browser a cookie");
  assert.match(cookie, /^kin_relay=/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.doesNotMatch(cookie, /HttpOnly/);
});

test("a credentialed XHR is served without rewriting the cookie", async () => {
  const env = recordingEnv();
  const res = await send(env, `/api/tasks?room=${ROOM}&key=${KEY}`, { Accept: "application/json", ...CORS });
  assert.equal(res.status, 200);
  assert.equal(param(env, "key"), KEY);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a cookie alone is enough, and reaches the room as a credential", async () => {
  const env = recordingEnv();
  const res = await send(env, "/assets/CodeViewer-abc123.css", { Cookie: credentialCookie(ROOM, KEY) });
  assert.equal(res.status, 200);
  assert.equal(param(env, "room"), ROOM);
  assert.equal(param(env, "key"), KEY);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a document reload survives on the cookie alone, and renews it", async () => {
  const env = recordingEnv();
  const res = await send(env, "/", {
    ...NAV,
    Cookie: `other=1; kin_relay=${encodeURIComponent(ROOM)}|${encodeURIComponent(KEY)}; tail=2`,
  });
  assert.equal(res.status, 200);
  assert.equal(param(env, "room"), ROOM);
  assert.match(res.headers.get("Set-Cookie") ?? "", /^kin_relay=/);
});

test("no query and no cookie is still a 400", async () => {
  const env = recordingEnv();
  assert.equal((await send(env, "/")).status, 400);
  assert.equal(env.seen.length, 0);
});

test("an unrelated or malformed cookie is not a credential", async () => {
  const env = recordingEnv();
  for (const Cookie of ["session=abc", "kin_relay=nonsense", "kin_relay=|", "kin_relay="]) {
    assert.equal((await send(env, "/", { Cookie })).status, 400, `${Cookie} must not authorize a request`);
  }
  assert.equal(env.seen.length, 0);
});

test("an over-long room is refused even when it comes from a cookie", async () => {
  const env = recordingEnv();
  const res = await send(env, "/", { Cookie: credentialCookie("c".repeat(129), KEY) });
  assert.equal(res.status, 400);
  assert.equal(env.seen.length, 0);
});

test("a socket upgrade still reads its credential from the query alone", async () => {
  const env = recordingEnv();
  const withCookieOnly = await send(env, "/api/ws", { Cookie: credentialCookie(ROOM, KEY), Upgrade: "websocket" });
  assert.equal(withCookieOnly.status, 400, "upgrades must not be rebuilt to inject a credential");
  assert.equal(env.seen.length, 0);
  const withQuery = await send(env, `/api/ws?room=${ROOM}&key=${KEY}`, {
    Upgrade: "websocket", "Sec-Fetch-Dest": "websocket", "Sec-Fetch-Mode": "websocket",
  });
  assert.equal(withQuery.status, 200);
  assert.equal(withQuery.headers.get("Set-Cookie"), null);
  assert.equal(param(env, "key"), KEY);
});

test("a malformed cookie ahead of a good one does not throw the good one away", async () => {
  const env = recordingEnv();
  const res = await send(env, "/", {
    Cookie: `kin_relay=nonsense; kin_relay=${encodeURIComponent(ROOM)}|${encodeURIComponent(KEY)}`,
  });
  assert.equal(res.status, 200);
  assert.equal(param(env, "room"), ROOM);
});

test("credential encoding survives a room or key that needs escaping", () => {
  const room = "room with spaces/and?punctuation";
  const key = "key+with=equals&amps";
  const parsed = decodeCredential(credentialCookie(room, key).split("=").slice(1).join("=").split(";")[0]);
  assert.deepEqual(parsed, { room, key });
  assert.equal(readCredentialCookie(new Request("https://x.test/", {
    headers: { Cookie: credentialCookie(room, key) },
  })).room, room);
});

test("a room-only link is answered by the room it names, not the room in the cookie", async () => {
  const env = keyedEnv();
  const res = await send(env, "/?room=room-b", { ...NAV, Cookie: credentialCookie(ROOM, KEY) });
  assert.equal(env.seen.length, 1);
  assert.equal(env.seen[0].id, "room-id:room-b", "the named room is the room that gets asked");
  assert.equal(param(env, "key"), null, "a link without a key must not be given one");
  assert.equal(res.status, 401);
});

test("a navigation the room refused does not overwrite a working cookie", async () => {
  const env = keyedEnv();
  const res = await send(env, `/?room=${ROOM}&key=stale`, { ...NAV, Cookie: credentialCookie(ROOM, KEY) });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a link that names only a key is refused, not answered from the cookie", async () => {
  const env = keyedEnv();
  const res = await send(env, "/?key=key-b", { ...NAV, Cookie: credentialCookie(ROOM, KEY) });
  assert.equal(res.status, 400);
  assert.equal(env.seen.length, 0);
});

test("a script cannot mint the cookie by claiming to want a document", async () => {
  const env = keyedEnv();
  const res = await send(env, `/?room=${ROOM}&key=${KEY}`, {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", ...CORS,
  });
  assert.equal(res.status, 200, "the query is still served — that path is unchanged");
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a browser that sends no Fetch Metadata gets no cookie, and no forged one either", async () => {
  const env = keyedEnv();
  const res = await send(env, `/?room=${ROOM}&key=${KEY}`, { Accept: "text/html" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a phone can reload and open a lazy chunk with nothing but the cookie", async () => {
  const env = liveEnv();
  const jar = new Map();
  const visit = async (path, navigate = false) => {
    const headers = navigate ? { ...NAV } : {};
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await send(env, path, headers);
    const set = res.headers.get("Set-Cookie");
    if (set) {
      const [pair] = set.split(";");
      const at = pair.indexOf("=");
      jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return res;
  };
  const opened = await visit(`/inbox?room=${encodeURIComponent(ROOM)}&key=${encodeURIComponent(KEY)}`, true);
  assert.equal(opened.status, 200, "the relay link the product hands out must open");
  assert.ok(jar.has("kin_relay"), "opening the link must seat the credential");
  const reloaded = await visit("/", true);
  assert.equal(reloaded.status, 200, "a reload must not be answered 401 or 400");
  assert.ok(reloaded.headers.get("Set-Cookie"), "a reload should renew the window");
  assert.equal((await visit("/assets/CodeViewer-DFFL7zmv.js")).status, 200, "the lazily imported chunk must load through the relay");
  for (const path of ["/", "/assets/CodeViewer-DFFL7zmv.js"]) {
    assert.equal((await send(env, path)).status, 400, `${path} must not be reachable without a credential`);
  }
});

test("a 304 from the daemon reaches the browser as a 304", async () => {
  const env = liveEnv({ status: 304, headers: { ETag: '"v1"' } });
  const res = await send(env, `/notes.html?room=${ROOM}&key=${KEY}`);
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("ETag"), '"v1"', "the validator must survive");
  assert.equal(await res.text(), "", "a 304 carries no body");
});
