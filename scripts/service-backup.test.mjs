import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archive, backup, destination, verify } from "./service-backup.mjs";

test("only verified daily copies rotate, with four older Monday-based weeks", async (t) => {
  const cwd = process.cwd(),
    root = fs.mkdtempSync(join(tmpdir(), "backup-"));
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true });
  });
  const source = join(root, "inputs"),
    key = randomBytes(32);
  fs.mkdirSync(join(root, "target"));
  process.chdir(join(root, "target"));
  assert.throws(() => destination({ volume: root }));
  await assert.rejects(backup(source, key));
  const foreign = archive(randomBytes(32), "20251212");
  fs.writeFileSync(foreign, "untouched");
  fs.writeFileSync(".partial", "untouched");
  for (let i = 1; i <= 46; i++) {
    const date = new Date(2026, 0, i, 12);
    const day =
      "2026" +
      String(date.getMonth() + 1).padStart(2, "0") +
      String(date.getDate()).padStart(2, "0");
    const input = join(source, "daily-" + day);
    fs.mkdirSync(join(input, "data"), { recursive: true });
    fs.writeFileSync(join(input, "revision"), "rev");
    fs.writeFileSync(join(input, "sites.dump"), "PGDMPexample");
    fs.writeFileSync(join(input, "data", "예시"), "ok");
    if (i === 1) {
      fs.mkdirSync(".sites.lock");
      await assert.rejects(backup(source, key, date));
      fs.rmdirSync(".sites.lock");
      fs.symlinkSync("/dev/null", join(input, "link"));
      await assert.rejects(backup(source, key, date));
      fs.unlinkSync(join(input, "link"));
    }
    const name = await backup(source, key, date);
    if (i === 46) {
      await backup(source, key, date);
      const days = [
        "0118",
        "0125",
        "0201",
        "0208",
        "0209",
        "0210",
        "0211",
        "0212",
        "0213",
        "0214",
        "0215",
      ];
      assert.deepEqual(
        fs.readdirSync(".").sort(),
        [
          foreign,
          ".partial",
          ...days.map((d) => archive(key, "2026" + d)),
        ].sort(),
      );
      await assert.rejects(verify(name, randomBytes(32), name));
      fs.appendFileSync(name, "corrupt");
      await assert.rejects(backup(source, key, date));
    }
  }
});
