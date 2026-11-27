# The install page (web flasher)

A web page that puts Apple Pi BLE on a Cafe over USB, from Chrome or Edge, with nothing to install. It writes the five parts of a release and nothing else: no "erase all", so the saved tapes and preset settings (LittleFS at 0x310000) stay. It can also copy those saved files off the Cafe first and put them back.

| File | What |
| --- | --- |
| `index.html` | the page, in the Cafe look (the same chassis as the Wi-Fi page, `cafe_wifi/web/page.html`) |
| `flasher.js` | connecting, the backup, the install (esptool-js over Web Serial) |
| `layout.js` | reads the Cafe's partition table and says what an install will do to its saved files; checks the manifest |
| `vendor/esptool-js-0.6.1.js` | Espressif's esptool-js 0.6.1, the single-file bundle (Apache 2.0, licence beside it) |
| `img/`, `fonts/` | copies of the Wi-Fi page's wood, silver, hardware and Barlow Condensed |
| `firmware/` | **made by `tools/make_flasher.py`**, not edited by hand: the five `.bin` files and `manifest.json`. Gitignored here; it lives in the public repo |

## What it writes

| Part | Offset | From |
| --- | --- | --- |
| `bootloader.bin` | 0x1000 | the Cafe firmware's export |
| `partitions.bin` | 0x8000 | the export, checked against `partitions.csv` |
| `boot_app0.bin` | 0xE000 | the export (points the next boot at the Cafe firmware) |
| `cafe-firmware.bin` | 0x10000 (app0, 1.625 MB) | `esp_cafe_apple_pi-BLE-Claude.ino.bin` |
| `wifi-program.bin` | 0x1B0000 (app1, 1.125 MB) | `cafe_wifi.ino.bin` |

Not written: nvs (Bluetooth pairing), drums (a kit sent from the Wi-Fi page), spiffs (the saved files), coredump. Flash mode, speed and size are kept as the Arduino build set them (`keep`). Each part is checked twice: its SHA-256 against the manifest after downloading, and its MD5 against the Cafe's flash after writing.

Before installing, the page reads the Cafe's partition table and tells the player one of:
- **keeps:** the saved files are where ours are (this layout, or Huge APP from older Apple π): they stay;
- **moves:** another layout keeps them elsewhere (the stock firmware, Default 4MB): they won't be found afterwards, and it asks before going on;
- **fresh / blank:** nothing to keep.

## Making a release

1. In the Arduino IDE, with the usual board settings (ESP32 Dev Module, Huge APP), **Sketch > Export Compiled Binary** for `esp_cafe_apple_pi-BLE-Claude.ino`, then for `cafe_wifi/cafe_wifi.ino`.
2. `python3 tools/make_flasher.py`. It refuses an export older than its sources, a build without `CAFE_BLE 1`, a partition table that isn't `partitions.csv`'s, and a program too big for its slot. The version comes from `CAFE_FW` in `ble.h`, so bump that first.
3. Try it: `tools/serve_flasher.sh` (serves `flasher/` at http://localhost:8000 and opens Chrome; keep its Terminal window open while you use the page, Ctrl-C to stop), then install on a Cafe.
4. Publish: `python3 tools/make_flasher.py --publish ../cafe-flasher` copies `flasher/` into your clone of the public repo and prints the git commands.

`node tools/flasher_test.mjs <a partitions.bin> flasher/firmware/manifest.json` runs the layout checks without a Cafe.

## Hosting

Web Serial only works on an `https://` page, and GitHub Pages on a private repo needs a paid plan, so the page lives in a **separate public repo** (for example `number-munchers/cafe-flasher`) that holds only this folder: the page, esptool-js and the released `.bin` files, no source. Turn on Pages in that repo (Settings > Pages > Deploy from a branch > `main`, `/ (root)`), and the page is at `https://number-munchers.github.io/cafe-flasher/`.

## Limits

- Chrome, Edge or Opera on a desktop computer. Not Safari, Firefox, iPhone or iPad.
- The Cafe's USB chip must show up as a serial port: on Windows and older Macs that can need the CP210x or CH340 driver.
- One Cafe at a time. Connected Cafes are reset into the bootloader to be written, then restarted.
