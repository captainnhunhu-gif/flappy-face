// Headless smoke test: launches the app in Chrome with a FAKE camera, captures
// console + errors, and reports whether the game reached the attract screen with
// MediaPipe loaded. Verifies the offline pipeline end-to-end (minus a real face).
const { spawn, execSync } = require("child_process");
const http = require("http");
const path = require("path");
const net = require("net");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 5199;
const CDP_PORT = 9333;

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve(d));
    }).on("error", reject);
  });
}

(async () => {
  // 1. start our static server
  const srv = spawn("node", [path.join(__dirname, "server.js")], {
    env: { ...process.env, PORT }, stdio: "ignore",
  });
  await wait(600);

  // 2. launch headless Chrome with a synthetic camera + auto-granted permission
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--remote-debugging-port=" + CDP_PORT,
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--no-sandbox",
    "--user-data-dir=/tmp/flappy-smoke-profile",
    `http://localhost:${PORT}/`,
  ], { stdio: "ignore" });

  await wait(1500);

  // 3. find the page target, connect via CDP over WebSocket (raw, no deps)
  let target;
  for (let i = 0; i < 10; i++) {
    try {
      const list = JSON.parse(await get(`http://localhost:${CDP_PORT}/json`));
      target = list.find((t) => t.type === "page" && t.url.includes("localhost:" + PORT));
      if (target) break;
    } catch {}
    await wait(400);
  }
  if (!target) { console.log("RESULT: FAIL (no page target)"); cleanup(1); return; }

  const WebSocket = makeWS();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const logs = [];
  let id = 0;
  const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));

  ws.on("open", () => {
    send("Runtime.enable");
    send("Log.enable");
    send("Page.enable");
  });
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    if (msg.method === "Runtime.consoleAPICalled") {
      logs.push("console." + msg.params.type + ": " +
        msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
    }
    if (msg.method === "Runtime.exceptionThrown") {
      logs.push("EXCEPTION: " + (msg.params.exceptionDetails.exception?.description ||
        msg.params.exceptionDetails.text));
    }
  });

  // 4. give the model time to load, then probe game state from the page
  await wait(9000);
  const probe = await evalJS(send, ws, `JSON.stringify({
    bootHidden: document.getElementById('bootOverlay').classList.contains('hidden'),
    bootMsg: document.getElementById('bootMsg').textContent,
    canvasPainted: (()=>{try{const c=document.getElementById('stage');
      return c.width>0 && c.height>0;}catch(e){return false;}})(),
    videoReady: document.getElementById('cam').readyState,
    videoW: document.getElementById('cam').videoWidth
  })`);

  console.log("\n=== console output ===");
  console.log(logs.length ? logs.join("\n") : "(none)");
  console.log("\n=== page probe ===");
  console.log(probe);

  const p = JSON.parse(probe || "{}");
  const ok = p.bootHidden === true && p.videoW > 0 && !logs.some((l) => l.startsWith("EXCEPTION"));
  console.log("\nRESULT:", ok ? "PASS — booted to attract, camera live, model loaded, no exceptions"
    : "FAIL — see output above");

  cleanup(ok ? 0 : 1);

  function cleanup(code) {
    try { chrome.kill(); } catch {}
    try { srv.kill(); } catch {}
    try { execSync("pkill -f flappy-smoke-profile"); } catch {}
    setTimeout(() => process.exit(code), 300);
  }

  function evalJS(send, ws, expr) {
    return new Promise((resolve) => {
      const myId = ++id;
      const onMsg = (raw) => {
        const m = JSON.parse(raw);
        if (m.id === myId) {
          ws.off("message", onMsg);
          resolve(m.result?.result?.value);
        }
      };
      ws.on("message", onMsg);
      ws.send(JSON.stringify({ id: myId, method: "Runtime.evaluate",
        params: { expression: expr, returnByValue: true } }));
    });
  }
})();

// Minimal WebSocket client (Node has no built-in ws; implement RFC6455 client).
function makeWS() {
  const crypto = require("crypto");
  const EventEmitter = require("events");
  return class WS extends EventEmitter {
    constructor(url) {
      super();
      const u = new URL(url);
      const key = crypto.randomBytes(16).toString("base64");
      this.sock = net.connect(u.port, u.hostname, () => {
        this.sock.write(
          `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
          `Host: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let handshook = false, buf = Buffer.alloc(0);
      this.sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (!handshook) {
          const i = buf.indexOf("\r\n\r\n");
          if (i === -1) return;
          handshook = true; buf = buf.slice(i + 4); this.emit("open");
        }
        while (buf.length >= 2) {
          const len0 = buf[1] & 127;
          let off = 2, len = len0;
          if (len0 === 126) { len = buf.readUInt16BE(2); off = 4; }
          else if (len0 === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) break;
          const payload = buf.slice(off, off + len);
          buf = buf.slice(off + len);
          this.emit("message", payload.toString());
        }
      });
    }
    send(str) {
      const payload = Buffer.from(str);
      const len = payload.length;
      let header;
      const mask = crypto.randomBytes(4);
      if (len < 126) { header = Buffer.from([0x81, 0x80 | len]); }
      else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
      else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
      this.sock.write(Buffer.concat([header, mask, masked]));
    }
  };
}
