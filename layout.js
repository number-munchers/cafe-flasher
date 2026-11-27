// layout.js: reading a Cafe's partition table, and deciding what an install will do to it.
// No browser APIs here, so tools/flasher_test.mjs can run it under node.
//
// The Apple Pi BLE layout (partitions.csv in the sketch folder, docs/specs/wifi.md):
//   nvs 0x9000 · otadata 0xE000 · app0 0x10000 (the Cafe firmware) · app1 0x1B0000 (the Wi-Fi program)
//   drums 0x2D0000 · spiffs 0x310000, 896 KB (LittleFS: the saved tapes and every preset's settings) · coredump 0x3F0000
// The saved files sit where Huge APP (3MB No OTA) put them, so a Cafe that ran Apple π keeps them through an install.

export const TABLE_OFFSET = 0x8000;
export const TABLE_SIZE = 0xC00;
export const SAVED = { offset: 0x310000, size: 0xE0000 }; // where the saved files live in our layout (and in Huge APP)

const TYPES = { 0: "app", 1: "data" };

/** Parse an ESP32 partition table (the 3 KB at 0x8000). Returns [] for an erased or missing one. */
export function parsePartitionTable(bytes) {
  const out = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i + 32 <= bytes.length; i += 32) {
    const m0 = bytes[i], m1 = bytes[i + 1];
    if (m0 === 0xAA && m1 === 0x50) {
      let label = "";
      for (let k = 0; k < 16; k++) { const c = bytes[i + 12 + k]; if (!c) break; label += String.fromCharCode(c); }
      out.push({
        type: TYPES[bytes[i + 2]] ?? String(bytes[i + 2]),
        subtype: bytes[i + 3],
        offset: dv.getUint32(i + 4, true),
        size: dv.getUint32(i + 8, true),
        label,
      });
    } else if (m0 === 0xEB && m1 === 0xEB) {
      continue; // the table's MD5 line
    } else {
      break; // 0xFF…: the end of the table
    }
  }
  return out;
}

const hex = n => "0x" + n.toString(16).toUpperCase();

/**
 * What installing will do to the saved files on this Cafe.
 * kind: "keeps"    — the saved-files area is where ours is: tapes and settings survive
 *       "fresh"    — no saved-files area in that place (a new Cafe, or other firmware): nothing of ours to keep
 *       "moves"    — the old firmware kept files somewhere else: they won't be found after the install
 *       "blank"    — no partition table at all (erased, or never flashed)
 */
export function judgeLayout(parts) {
  if (!parts.length) return { kind: "blank", wifiSlot: false, text: "This Cafe has no partition table (erased, or never flashed). Nothing to keep." };
  const fs = parts.find(p => p.type === "data" && (p.subtype === 0x82 || p.subtype === 0x81 || p.label === "spiffs" || p.label === "littlefs"));
  const wifiSlot = parts.some(p => p.type === "app" && p.subtype === 0x11 && p.offset === 0x1B0000);
  if (fs && fs.offset === SAVED.offset && fs.size === SAVED.size) {
    return { kind: "keeps", wifiSlot, text: wifiSlot
      ? "This Cafe already has the Apple Pi BLE layout. Its saved tapes and settings stay as they are."
      : "This Cafe has the Huge APP layout (Apple π). Its saved tapes and settings stay; the install adds the Wi-Fi slot." };
  }
  if (fs) {
    return { kind: "moves", wifiSlot, fsAt: fs.offset, text:
      `This Cafe keeps its saved files at ${hex(fs.offset)}, not where Apple Pi BLE looks for them (${hex(SAVED.offset)}). ` +
      "Files saved by its current firmware won't be found after the install." };
  }
  return { kind: "fresh", wifiSlot, text: "This Cafe has no saved-files area where Apple Pi BLE keeps one. Nothing to keep." };
}

/** Check a manifest's parts against the layout: each part inside its slot, and nothing written over the saved files. */
export function checkManifest(man) {
  const errs = [];
  if (!man || !Array.isArray(man.parts) || !man.parts.length) return ["The firmware list (manifest.json) is empty."];
  const slots = { app0: [0x10000, 0x1A0000], app1: [0x1B0000, 0x120000] };
  for (const p of man.parts) {
    if (typeof p.offset !== "number" || typeof p.size !== "number") { errs.push(`${p.file}: no offset or size`); continue; }
    const end = p.offset + p.size;
    if (p.offset < SAVED.offset + SAVED.size && end > SAVED.offset) errs.push(`${p.file} would write over the saved files`);
    const s = slots[p.slot];
    if (s && (p.offset !== s[0] || p.size > s[1])) errs.push(`${p.file} doesn't fit its slot (${p.size} bytes, slot ${s[1]})`);
    if (end > 0x400000) errs.push(`${p.file} runs past the end of the 4 MB flash`);
  }
  const sorted = [...man.parts].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].offset + sorted[i - 1].size > sorted[i].offset) errs.push(`${sorted[i - 1].file} overlaps ${sorted[i].file}`);
  }
  return errs;
}
