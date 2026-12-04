import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { createHash, randomBytes } from "node:crypto";
import { DAEMON_WS } from "./config";
import type { WSMessage } from "./daemon-api";

export type WSHandlers = {
  onMessage: (msg: WSMessage) => void;
  onStatus: (status: "connected" | "disconnected" | "connecting") => void;
};

export class DaemonWS {
  private socket: Socket | null = null;
  private token: string | null = null;
  private handlers: WSHandlers;
  private closed = false;
  private backoffMs = 1000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private buf = Buffer.alloc(0);
  private headerDone = false;

  constructor(handlers: WSHandlers) {
    this.handlers = handlers;
  }

  connect(token: string): void {
    this.token = token;
    this.closed = false;
    this.open();
  }

  disconnect(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardownSocket();
    this.handlers.onStatus("disconnected");
  }

  private open(): void {
    if (this.closed || !this.token) return;
    this.handlers.onStatus("connecting");
    const url = new URL(DAEMON_WS);
    url.searchParams.set("token", this.token);
    console.log("[kin-desktop] WS connecting", DAEMON_WS);

    const isTLS = url.protocol === "wss:";
    const port = Number(url.port) || (isTLS ? 443 : 80);
    const host = url.hostname;
    const key = randomBytes(16).toString("base64");
    const expectedAccept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");

    const onConnected = (sock: Socket) => {
      this.socket = sock;
      this.buf = Buffer.alloc(0);
      this.headerDone = false;
      sock.write(
        `GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
      sock.on("data", (chunk: Buffer) => this.onData(chunk, expectedAccept));
      sock.on("error", (err) => {
        console.warn("[kin-desktop] WS socket error", err.message);
        this.failAndReconnect();
      });
      sock.on("close", () => {
        if (this.socket !== sock) return;
        this.socket = null;
        this.handlers.onStatus("disconnected");
        this.scheduleReconnect();
      });
    };

    try {
      const sock = isTLS
        ? tlsConnect({ host, port, servername: host }, () => onConnected(sock))
        : netConnect({ host, port }, () => onConnected(sock));
      sock.on("error", (err) => {
        console.warn(`[kin-desktop] WS ${isTLS ? "tls" : "net"} error`, err.message);
        this.failAndReconnect();
      });
    } catch (err) {
      console.error("[kin-desktop] WS construct failed", err);
      this.scheduleReconnect();
    }
  }

  private onData(chunk: Buffer, expectedAccept: string): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    if (!this.headerDone) {
      const idx = this.buf.indexOf("\r\n\r\n");
      if (idx < 0) return;
      const header = this.buf.subarray(0, idx).toString("utf8");
      this.buf = this.buf.subarray(idx + 4);
      this.headerDone = true;
      if (!/^HTTP\/1\.1 101/i.test(header)) {
        console.warn("[kin-desktop] WS handshake failed:", header.split("\r\n")[0]);
        return this.failAndReconnect();
      }
      const accept = header.split("\r\n").find((l) => /^sec-websocket-accept:/i.test(l))?.split(":")[1]?.trim();
      if (accept !== expectedAccept) {
        console.warn("[kin-desktop] WS accept mismatch");
        return this.failAndReconnect();
      }
      console.log("[kin-desktop] WS connected");
      this.backoffMs = 1000;
      this.handlers.onStatus("connected");
    }
    this.consumeFrames();
  }

  private consumeFrames(): void {
    while (this.buf.length >= 2) {
      const opcode = this.buf[0] & 0x0f;
      const masked = (this.buf[1] & 0x80) !== 0;
      let len = this.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          console.warn("[kin-desktop] WS frame too large");
          return this.failAndReconnect();
        }
        len = Number(big);
        off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < off + maskLen + len) return;
      let payload: Buffer = this.buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) payload = xorMask(payload, this.buf.subarray(off, off + 4));
      this.buf = this.buf.subarray(off + maskLen + len);

      if (opcode === 0x8) return this.teardownSocket();
      if (opcode === 0x9) {
        this.sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0x1) {
        try {
          this.handlers.onMessage(JSON.parse(payload.toString("utf8")) as WSMessage);
        } catch (err) {
          console.warn("[kin-desktop] WS bad message", err);
        }
      }
    }
  }

  private sendFrame(opcode: number, payload: Buffer): void {
    if (!this.socket) return;
    const mask = randomBytes(4);
    const len = payload.length;
    const header = Buffer.alloc(len < 126 ? 2 : len < 65536 ? 4 : 10);
    header[0] = 0x80 | (opcode & 0x0f);
    if (len < 126) {
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, mask, xorMask(payload, mask)]));
  }

  private failAndReconnect(): void {
    this.teardownSocket();
    this.handlers.onStatus("disconnected");
    this.scheduleReconnect();
  }

  private teardownSocket(): void {
    const s = this.socket;
    this.socket = null;
    if (s) {
      try { s.destroy(); } catch {}
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 15_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, wait);
  }
}

function xorMask(payload: Buffer, mask: Buffer): Buffer {
  const out = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ mask[i % 4];
  return out;
}
