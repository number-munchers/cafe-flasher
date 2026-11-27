// flasher.js: the install page. Talks to the Cafe's ESP32 over USB with esptool-js (Web Serial: Chrome or Edge).
// It writes the five parts in firmware/manifest.json and nothing else: no "erase all", so the saved files
// (tapes and preset settings, 0x310000) are never touched. See README.md in this folder.

import { ESPLoader, Transport } from "./vendor/esptool-js-0.6.1.js";
import { parsePartitionTable, judgeLayout, checkManifest, TABLE_OFFSET, TABLE_SIZE, SAVED } from "./layout.js";

const $ = id => document.getElementById(id);
const kb = n => Math.round(n / 1024).toLocaleString() + " KB";

const state = { man: null, manErr: null, blobs: null, port: null, transport: null, loader: null, layout: null, busy: false };

// ---------- the log (for when something goes wrong) ----------
const logLines = [];
function log(s) {
  logLines.push(s);
  const el = $("log");
  el.textContent = logLines.slice(-400).join("\n");
  el.scrollTop = el.scrollHeight;
}
const terminal = { clean() {}, writeLine: log, write: s => log(String(s).replace(/\n$/, "")) };

// ---------- small UI helpers ----------
function setStatus(id, text, kind = "") { const el = $(id); el.textContent = text; el.className = "status" + (kind ? " " + kind : ""); }
function setLed(id, mode) { const el = $(id); el.className = "led" + (mode ? " " + mode : ""); }
function progress(id, frac) { $(id).firstElementChild.style.width = Math.max(0, Math.min(1, frac)) * 100 + "%"; }

function render() {
  const connected = !!state.loader;
  $("k-connect-t").textContent = connected ? "Disconnect" : "Connect the Cafe";
  $("k-connect").disabled = state.busy;
  const keeps = connected && state.layout && (state.layout.kind === "keeps" || state.layout.kind === "moves");
  $("p-saved").hidden = !keeps;
  $("k-backup").disabled = !keeps || state.busy;
  $("k-restore").disabled = !keeps || state.busy;
  $("k-install").disabled = !connected || state.busy || !state.man || !!state.manErr;
  setLed("lamp", connected ? (state.busy ? "blink" : "on") : "");
}

// ---------- the firmware list ----------
async function loadManifest() {
  try {
    const r = await fetch("firmware/manifest.json", { cache: "no-store" });
    if (!r.ok) throw new Error("no firmware/manifest.json (" + r.status + ")");
    const man = await r.json();
    const errs = checkManifest(man);
    if (errs.length) throw new Error(errs.join("; "));
    state.man = man;
    $("cap-sub").textContent = "APPLE PI BLE " + man.version;
    $("ver").textContent = man.version;
    $("built").textContent = man.built ? man.built.slice(0, 10) : "";
    const list = $("parts");
    list.replaceChildren(...man.parts.filter(p => p.shown).map(p => {
      const li = document.createElement("div"); li.className = "row nw";
      li.innerHTML = `<span class="pdot"></span><span class="nm"></span><span class="val"></span>`;
      li.children[1].textContent = p.name; li.children[2].textContent = kb(p.size);
      return li;
    }));
  } catch (e) {
    state.manErr = e.message;
    setStatus("st-install", "This page has no firmware to install: " + e.message, "alert");
  }
  render();
}

async function fetchParts() {
  if (state.blobs) return state.blobs;
  const out = [];
  for (const p of state.man.parts) {
    const r = await fetch("firmware/" + p.file, { cache: "no-store" });
    if (!r.ok) throw new Error(`couldn't download ${p.file} (${r.status})`);
    const data = new Uint8Array(await r.arrayBuffer());
    if (data.length !== p.size) throw new Error(`${p.file} is ${data.length} bytes, expected ${p.size}`);
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map(b => b.toString(16).padStart(2, "0")).join("");
    if (sha !== p.sha256) throw new Error(`${p.file} didn't download intact (checksum differs)`);
    out.push({ data, address: p.offset, md5: p.md5, part: p });
  }
  state.blobs = out;
  return out;
}

// ---------- connecting ----------
async function connect() {
  if (!("serial" in navigator)) return;
  let port;
  try { port = await navigator.serial.requestPort(); }
  catch { return; } // (closed the chooser)
  state.busy = true; render();
  setLed("led-cafe", "blink");
  setStatus("st-cafe", "Talking to the Cafe…");
  try {
    const transport = new Transport(port, true);
    const baud = $("slow").checked ? 115200 : 460800;
    const loader = new ESPLoader({ transport, baudrate: baud, terminal, debugLogging: false });
    const chip = await loader.main();
    log("chip: " + chip);
    if (!/^ESP32(?!-)/i.test(loader.chip.CHIP_NAME || "")) throw new Error(`this is an ${loader.chip.CHIP_NAME}, not the Cafe's ESP32`);
    let size = "";
    try { size = await loader.detectFlashSize(); } catch { /* older chips: carry on */ }
    log("flash: " + size);
    if (size && size !== "4MB") throw new Error(`its flash is ${size}; the Cafe's is 4 MB`);
    const table = await loader.readFlash(TABLE_OFFSET, TABLE_SIZE);
    const parts = parsePartitionTable(table);
    log("partitions: " + parts.map(p => `${p.label}@0x${p.offset.toString(16)}+0x${p.size.toString(16)}`).join(" "));
    Object.assign(state, { port, transport, loader, layout: judgeLayout(parts) });
    setLed("led-cafe", "on");
    setStatus("st-cafe", "Connected: " + chip.replace(/\s*\(.*\)$/, "") + (size ? " · " + size.replace("MB", " MB") : ""), "ok");
    $("layout").textContent = state.layout.text;
    $("layout").className = "note" + (state.layout.kind === "moves" ? " warnnote" : "");
  } catch (e) {
    log("connect failed: " + (e && e.message || e));
    setLed("led-cafe", "");
    setStatus("st-cafe", "Couldn't reach the Cafe: " + friendly(e), "alert");
    try { await port.close(); } catch {}
    Object.assign(state, { transport: null, loader: null, layout: null });
  }
  state.busy = false; render();
}

async function disconnect(reset = false) {
  const { transport, loader } = state;
  Object.assign(state, { transport: null, loader: null, layout: null, port: null });
  try { if (reset && loader) await loader.after("hard_reset"); } catch {}
  try { if (transport) await transport.disconnect(); } catch {}
  setLed("led-cafe", "");
  $("layout").textContent = "";
  render();
}

function friendly(e) {
  const m = String(e && e.message || e);
  if (/Failed to connect|Timeout|timed out|sync/i.test(m))
    return "it didn't answer. Check the cable carries data (not a charge-only one), close the Arduino IDE's serial monitor, then try again; or tick SLOW.";
  if (/open|busy|in use|Failed to execute 'open'/i.test(m)) return "the port is in use. Close the Arduino IDE or any serial monitor, then try again.";
  return m;
}

// ---------- the saved files ----------
async function backup() {
  if (!state.loader) return;
  state.busy = true; render();
  setStatus("st-saved", "Copying the saved files off the Cafe… (896 KB, about half a minute)");
  try {
    const data = await state.loader.readFlash(SAVED.offset, SAVED.size, (_pkt, got, total) => progress("pr-saved", got / total));
    const d = new Date(), stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    a.download = `cafe-saved-files-${stamp}.bin`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    setStatus("st-saved", `Saved as ${a.download}. Keep it: "Put a backup back" writes it to this Cafe or another one.`, "ok");
  } catch (e) {
    log("backup failed: " + (e && e.message || e));
    setStatus("st-saved", "The copy didn't finish: " + friendly(e), "alert");
  }
  state.busy = false; render();
}

async function restore(file) {
  if (!state.loader || !file) return;
  if (file.size !== SAVED.size) { setStatus("st-saved", `That file is ${kb(file.size)}; a backup from this page is exactly 896 KB.`, "alert"); return; }
  if (!confirm("Replace every saved tape and setting on this Cafe with the backup? What's on it now is lost.")) return;
  state.busy = true; render();
  setStatus("st-saved", "Writing the backup to the Cafe…");
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    await state.loader.writeFlash({ fileArray: [{ data, address: SAVED.offset }], flashMode: "keep", flashFreq: "keep", flashSize: "keep",
      eraseAll: false, compress: true, reportProgress: (_i, w, t) => progress("pr-saved", w / t) });
    setStatus("st-saved", "Backup written. The Cafe uses it from its next start.", "ok");
  } catch (e) {
    log("restore failed: " + (e && e.message || e));
    setStatus("st-saved", "The write didn't finish: " + friendly(e) + " Try again before unplugging.", "alert");
  }
  state.busy = false; render();
}

// ---------- installing ----------
async function install() {
  if (!state.loader || !state.man) return;
  if (state.layout && state.layout.kind === "moves" &&
      !confirm("Files saved by this Cafe's current firmware won't be found after the install. Install anyway?")) return;
  state.busy = true; render();
  progress("pr-install", 0);
  try {
    setStatus("st-install", "Downloading the firmware…");
    const blobs = await fetchParts();
    const total = blobs.reduce((n, b) => n + b.data.length, 0);
    const before = blobs.map((_, i) => blobs.slice(0, i).reduce((n, b) => n + b.data.length, 0));
    let md5i = 0;
    setStatus("st-install", "Installing… don't unplug the Cafe.");
    await state.loader.writeFlash({
      fileArray: blobs.map(b => ({ data: b.data, address: b.address })),
      flashMode: "keep", flashFreq: "keep", flashSize: "keep", // (the Arduino build already set these in the bootloader)
      eraseAll: false, compress: true,
      reportProgress: (i, written, t) => {
        progress("pr-install", (before[i] + blobs[i].data.length * (written / t)) / total);
        $("st-install").textContent = `Installing ${blobs[i].part.name}… don't unplug the Cafe.`;
      },
      calculateMD5Hash: () => blobs[md5i++].md5, // checked against the flash after each part is written
    });
    progress("pr-install", 1);
    setStatus("st-install", `Done. The Cafe is restarting with Apple Pi BLE ${state.man.version}. You can unplug it and open the app.`, "ok");
    setLed("led-install", "on");
    await disconnect(true);
    setStatus("st-cafe", "The Cafe restarted, so the page let go of it. Connect again only to install again.", "");
  } catch (e) {
    log("install failed: " + (e && e.message || e));
    setStatus("st-install", "The install didn't finish: " + friendly(e) + " Connect again and press INSTALL; the Cafe recovers from a second try.", "alert");
  }
  state.busy = false; render();
}

// ---------- start ----------
function start() {
  const ok = "serial" in navigator && window.isSecureContext;
  $("p-browser").hidden = ok;
  $("k-connect").hidden = !ok;
  $("k-connect").addEventListener("click", () => state.loader ? disconnect(false) : connect());
  $("k-backup").addEventListener("click", backup);
  $("k-restore").addEventListener("click", () => $("f-restore").click());
  $("f-restore").addEventListener("change", e => { const f = e.target.files[0]; e.target.value = ""; restore(f); });
  $("k-install").addEventListener("click", install);
  $("k-log").addEventListener("click", () => { const d = $("p-log"); d.hidden = !d.hidden; if (!d.hidden) d.scrollIntoView({ behavior: "smooth" }); });
  $("k-copylog").addEventListener("click", () => navigator.clipboard && navigator.clipboard.writeText(logLines.join("\n")));
  if ("serial" in navigator) navigator.serial.addEventListener("disconnect", e => {
    if (state.port && e.target === state.port) { log("the Cafe was unplugged"); disconnect(false); setStatus("st-cafe", "Unplugged.", ""); }
  });
  window.addEventListener("beforeunload", e => { if (state.busy) { e.preventDefault(); e.returnValue = ""; } });
  render();
  loadManifest();
}
start();
