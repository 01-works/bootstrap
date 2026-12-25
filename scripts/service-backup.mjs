// Run with Node 22+ on macOS. Only completed Sites daily directories are inputs.
import { execFileSync, spawn } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";

function check(ok) {
  if (!ok) throw new Error("backup check failed");
}

export function destination({ volume, uuid, directory }) {
  check(/^\/Volumes\/[^/]+$/.test(volume) && realpathSync(volume) === volume);
  const device = lstatSync(volume).dev;
  const plist = execFileSync("/usr/sbin/diskutil", ["info", "-plist", volume]);
  const field = (name) =>
    execFileSync("/usr/bin/plutil", ["-extract", name, "raw", "-"], {
      input: plist,
      encoding: "utf8",
    }).trim();
  check(field("MountPoint") === volume && field("VolumeUUID") === uuid);
  check(/^[a-zA-Z0-9_-]+$/.test(directory));
  const target = join(volume, directory);
  check(
    realpathSync(target) === target &&
      lstatSync(target).dev === lstatSync(volume).dev,
  );
  // Pin the mounted filesystem. Never create the destination or reopen by absolute path.
  process.chdir(target);
  check(lstatSync(".").dev === device && device !== lstatSync("/Volumes").dev);
}

function size(path) {
  const st = lstatSync(path);
  if (st.isDirectory())
    return (
      1024 + readdirSync(path).reduce((n, f) => n + size(join(path, f)), 0)
    );
  check(st.isFile());
  return st.size + 2048;
}

// Bind the name to this key and date. Ignore other files, including other keys' archives.
export function archive(key, day) {
  const id = createHmac("sha256", key)
    .update("sites-v1-" + day)
    .digest("hex")
    .slice(0, 32);
  return `sites-v1-${day}-${id}.gcm`;
}

function expired(key, today) {
  const days = [];
  for (const file of readdirSync(".")) {
    const day = /^sites-v1-(\d{8})-/.exec(file)?.[1];
    if (
      day &&
      day <= today &&
      archive(key, day) === file &&
      lstatSync(file).isFile()
    )
      days.push(day);
  }
  const weeks = new Set();
  return days
    .sort()
    .reverse()
    .slice(7)
    .filter((day) => {
      const date = Date.UTC(
        +day.slice(0, 4),
        +day.slice(4, 6) - 1,
        +day.slice(6),
      );
      const week = Math.floor((date / 86400000 + 3) / 7);
      if (weeks.has(week) || weeks.size >= 4) return true;
      weeks.add(week);
      return false;
    })
    .map((day) => archive(key, day));
}

function digest(hash) {
  return async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  };
}

// Format: 12-byte nonce, encrypted tar, 16-byte GCM tag. Only extract after success.
export async function verify(file, key, name, output) {
  const stat = lstatSync(file);
  check(stat.isFile() && stat.size > 28);
  const nonce = Buffer.alloc(12),
    tag = Buffer.alloc(16);
  const fd = openSync(file, "r");
  try {
    check(
      readSync(fd, nonce, 0, 12, 0) === 12 &&
        readSync(fd, tag, 0, 16, stat.size - 16) === 16,
    );
  } finally {
    closeSync(fd);
  }
  const cipher = createDecipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(tag);
  const hash = createHash("sha256");
  await pipeline(
    createReadStream(file, { start: 12, end: stat.size - 17 }),
    cipher,
    digest(hash),
    output
      ? createWriteStream(output, { flags: "wx", mode: 0o600 })
      : new Writable({
          write(chunk, enc, done) {
            done();
          },
        }),
  );
  return hash.digest("hex");
}

export async function backup(
  source,
  key,
  now = new Date(),
  progress = () => {},
) {
  check(isAbsolute(source) && key.length === 32);
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("");
  const input = join(source, "daily-" + day);
  const name = archive(key, day);
  progress("lock");
  mkdirSync(".sites.lock");
  try {
    progress("daily");
    check(
      lstatSync(input).isDirectory() &&
        lstatSync(join(input, "data")).isDirectory(),
    );
    const revision = lstatSync(join(input, "revision"));
    check(
      revision.isFile() &&
        revision.size > 0 &&
        lstatSync(join(input, "sites.dump")).isFile(),
    );
    const bytes = size(input);
    const fd = openSync(join(input, "sites.dump"), "r");
    try {
      const magic = Buffer.alloc(5);
      readSync(fd, magic);
      check(magic.toString() === "PGDMP");
    } finally {
      closeSync(fd);
    }
    if (readdirSync(".").includes(name)) {
      progress("verify");
      await verify(name, key, name);
    } else {
      progress("space");
      const space = statfsSync(".");
      check(space.bavail * space.bsize > bytes + 1024 ** 3);
      progress("copy");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(name));
      const hash = createHash("sha256");
      const temp = "." + name + "." + nonce.toString("hex");
      const out = openSync(temp, "wx", 0o600);
      try {
        try {
          const tar = spawn(
            "/usr/bin/tar",
            ["-cf", "-", "-C", source, basename(input)],
            {
              stdio: ["ignore", "pipe", "ignore"],
              env: { COPYFILE_DISABLE: "1", LC_ALL: "en_US.UTF-8" },
            },
          );
          const status = new Promise((resolve) => {
            tar.on("error", () => resolve(-1));
            tar.on("close", resolve);
          });
          async function* frame(chunks) {
            yield nonce;
            yield* chunks;
            yield cipher.getAuthTag();
          }
          await pipeline(
            tar.stdout,
            digest(hash),
            cipher,
            frame,
            createWriteStream(temp, { fd: out, autoClose: false }),
          );
          check((await status) === 0);
          fsyncSync(out);
        } finally {
          closeSync(out);
        }
        progress("verify");
        check((await verify(temp, key, name)) === hash.digest("hex"));
        renameSync(temp, name);
      } catch (error) {
        unlinkSync(temp);
        throw error;
      }
    }
    progress("retention");
    for (const old of expired(key, day)) {
      await verify(old, key, old);
      unlinkSync(old);
    }
    return name;
  } finally {
    rmdirSync(".sites.lock");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let stage = "config";
  try {
    process.umask(0o077);
    const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
    stage = "volume";
    destination(config);
    stage = "key";
    const hex = execFileSync(
      "/usr/bin/security",
      [
        "find-generic-password",
        "-s",
        "bootstrap.service-backup",
        "-a",
        "sites-v1",
        "-w",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 },
    ).trim();
    check(/^[0-9a-f]{64}$/.test(hex));
    const key = Buffer.from(hex, "hex");
    if (process.argv.length === 3) {
      await backup(config.source, key, new Date(), (value) => {
        stage = value;
      });
      stage = "backup";
    } else {
      stage = "restore";
      const [, , , day, output] = process.argv;
      check(
        /^\d{8}$/.test(day) && isAbsolute(output) && process.argv.length === 5,
      );
      const name = archive(key, day);
      // Keep unauthenticated bytes private. Publish without overwriting an existing file.
      const parent = lstatSync(dirname(output));
      check(
        parent.isDirectory() &&
          !(parent.mode & 0o077) &&
          parent.dev === lstatSync("/private/tmp").dev,
      );
      const temp = output + "." + randomBytes(12).toString("hex");
      try {
        await verify(name, key, name, temp);
        linkSync(temp, output);
      } finally {
        try {
          unlinkSync(temp);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
    console.log(new Date().toISOString(), stage, "ok");
  } catch {
    console.error(new Date().toISOString(), stage, "failed");
    process.exitCode = 1;
    try {
      execFileSync(
        "/usr/bin/osascript",
        [
          "-e",
          'display notification "Check the local backup log." with title "Service backup failed"',
        ],
        { stdio: "ignore", timeout: 5000 },
      );
    } catch {
      /* stderr and exit status remain available without notification permission. */
    }
  }
}
