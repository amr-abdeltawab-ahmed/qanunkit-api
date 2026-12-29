// Downloads the real-document samples listed in test/fixtures/real-samples.json into
// test/fixtures/real/ (git-ignored) and verifies each SHA-256. Re-running skips verified files.
//   node scripts/fetch-real-samples.mjs
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const { samples } = JSON.parse(readFileSync(join(root, "test/fixtures/real-samples.json"), "utf8"));
const dir = join(root, "test/fixtures/real");
mkdirSync(dir, { recursive: true });
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

let failed = 0;
for (const s of samples) {
  const dest = join(dir, s.file);
  if (existsSync(dest) && sha(readFileSync(dest)) === s.sha256) {
    console.log(`ok (cached)  ${s.file}`);
    continue;
  }
  try {
    let res;
    // The Internet Archive rate-limits (429) and has transient 5xx: retry with backoff.
    for (let attempt = 1; ; attempt++) {
      res = await fetch(s.url, { signal: AbortSignal.timeout(120_000) });
      if (res.ok || attempt === 5 || !(res.status === 429 || res.status >= 500)) break;
      const wait = Number(res.headers.get("retry-after")) * 1000 || attempt * 15_000;
      console.log(`retry        ${s.file}: HTTP ${res.status}, waiting ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (sha(buf) !== s.sha256) throw new Error(`checksum mismatch (${sha(buf)})`);
    writeFileSync(dest, buf, { mode: 0o644 });
    console.log(`ok           ${s.file} (${buf.length} bytes)`);
  } catch (err) {
    failed++;
    console.error(`FAILED       ${s.file}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
