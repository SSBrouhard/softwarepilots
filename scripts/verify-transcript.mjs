// Hash the original UTF-8 HTML bytes with only its checksum field zero-filled.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const [file, trustedDigest] = process.argv.slice(2);
if (!file) throw Error("Usage: node scripts/verify-transcript.mjs FILE.html [trusted-sha256]");
const bytes = await readFile(file);
const marker = Buffer.from('<code id="transcript-sha256">');
const offset = bytes.indexOf(marker);
if (offset < 0 || bytes.indexOf(marker, offset + 1) !== -1) throw Error("Missing or duplicate digest field");
const start = offset + marker.length;
const recorded = bytes.toString("ascii", start, start + 64);
if (!/^[0-9a-f]{64}$/.test(recorded) || bytes.toString("ascii",start+64,start+71) !== "</code>") throw Error("Malformed digest field");
bytes.fill(0x30, start, start + 64);
const actual = createHash("sha256").update(bytes).digest("hex");
if (actual !== recorded || (trustedDigest !== undefined && actual !== trustedDigest)) throw Error("Transcript digest mismatch");
console.log("Verified SHA-256", actual);
