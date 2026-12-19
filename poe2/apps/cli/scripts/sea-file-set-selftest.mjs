// SPDX-License-Identifier: GPL-3.0-only
// Self-test of the pob2 file set (sea-file-set.mjs), run by `release-tools.mjs --self-test`.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  buildTarHeader,
  collectTreeEntries,
  writeReproducibleTarGz,
  writeReproducibleZip,
} from "./release-pack.mjs";
import { runSeaEmptyDirSelfTest } from "./sea-empty-dir-selftest.mjs";
import {
  assertSeaDir,
  expectedSeaFiles,
  renderSeaFileList,
  SEA_FILE_LIST_NAME,
  seaArchiveProblems,
  seaExecutables,
} from "./sea-file-set.mjs";

// A made-up checkout, so the cases below do not move when the real lists change.
const DEMO_SEA_ASSETS = {
  skills: ["skill/SKILL.md", "skill/references/notes.md"],
  ssot: { lua: "assets/lua", data: "assets/data" },
};
const DEMO_MANIFEST = {
  assetRoot: "assets",
  files: [
    { file: "lua/runner.lua" },
    { file: "data/facts.json" },
    { file: "data/meta/items.json" },
  ],
};
const DEMO_SHARED =
  "ATTRIBUTION.md LICENSE assets/CHANGELOG.md assets/skill/SKILL.md " +
  "assets/skill/references/notes.md assets/ssot/data/facts.json " +
  "assets/ssot/data/meta/items.json assets/ssot/lua/runner.lua cpu_worker.cjs";
const DEMO_RUNTIME = "runtime/bin/lua-utf8.so runtime/bin/luajit runtime/bin/runtime.stamp";
// The whole set of each target and the files of it that must be executable, written out: what a
// platform and a runtime add is pinned here.
const DEMO_SETS = [
  [{ windows: true, posixRuntime: false }, `${DEMO_SHARED} koffi.node pob2.exe sea-files.txt`, ""],
  [{ windows: false, posixRuntime: false }, `${DEMO_SHARED} pob2 sea-files.txt`, "pob2"],
  [
    { windows: false, posixRuntime: true },
    `${DEMO_SHARED} pob2 ${DEMO_RUNTIME} sea-files.txt`,
    "pob2 runtime/bin/lua-utf8.so runtime/bin/luajit",
  ],
];
// A target has to state both parts, as booleans: one left out or put another way must not
// quietly get a set.
const UNSTATED_TARGETS = [
  undefined,
  { windows: false },
  { windows: "no", posixRuntime: true },
  { windows: false, posixRuntime: "yes" },
];

const skill = (rel) => (seaAssets) => seaAssets.skills.push(rel);
const asset = (file) => (_seaAssets, manifest) => manifest.files.push({ file });
const group = (entry) => (seaAssets) => Object.assign(seaAssets.ssot, entry);
const OUTSIDE = /is not a path inside/;
const UNSTAGED = /no "ssot" directory/;
const NO_GROUP = /"ssot" must map/;
// What is wrong, the edit that makes the made-up lists so, and the refusal it must draw.
const REFUSED_LISTS = [
  ["an asset no group stages", asset("docs/notes.md"), UNSTAGED],
  ["an asset beside the directory of a group", asset("lua-old/runner.lua"), UNSTAGED],
  [
    "a skill path that leaves the directory",
    skill("../SKILL.md"),
    /sea-assets\.json: "\.\.\/SKILL\.md" is not a path inside/,
  ],
  [
    "an asset path that leaves the directory",
    asset("lua/../../runner.lua"),
    /manifest\.json: "lua\/\.\.\/\.\.\/runner\.lua" is not a path inside/,
  ],
  // These do not climb out and still must not pass: each names a file a second way, or a path
  // that means something else on Windows.
  ["a path that steps back and stays inside", skill("skill/../skill/notes.md"), OUTSIDE],
  ["a path through the directory it is in", skill("skill/./notes.md"), OUTSIDE],
  ["a path with an empty part", skill("skill//notes.md"), OUTSIDE],
  ["a path with a backslash", skill("skill\\notes.md"), OUTSIDE],
  ["a path on a drive", skill("C:notes.md"), OUTSIDE],
  ["one file listed twice", skill("skill/SKILL.md"), /lists assets\/skill\/SKILL\.md twice/],
  [
    "skills that are not a list",
    (seaAssets) => Object.assign(seaAssets, { skills: "skill/SKILL.md" }),
    /lacks a "skills" list/,
  ],
  ["a group that is not a directory", group({ files: [{ src: "a", dest: "b" }] }), NO_GROUP],
  ["a group named as a path", group({ "lua/more": "assets/more" }), NO_GROUP],
  ["a group named as the directory above", group({ "..": "assets/more" }), NO_GROUP],
  [
    "a manifest without files",
    (_seaAssets, manifest) => Object.assign(manifest, { files: undefined }),
    /"files" list/,
  ],
];

const at = (dir, rel) => path.join(dir, ...rel.split("/"));

function messageOf(run) {
  try {
    run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}

function expectProblem(what, problems, found) {
  if (!problems.some((problem) => problem.includes(found))) {
    throw new Error(`Self-test: verify of ${what} drew: ${problems.join("; ") || "no problem"}`);
  }
}

function writeDemoCheckout(poe2Root, seaAssets, manifest) {
  for (const [rel, list] of [
    ["apps/cli/sea-assets.json", seaAssets],
    ["assets/manifest.json", manifest],
  ]) {
    fs.mkdirSync(path.dirname(at(poe2Root, rel)), { recursive: true });
    fs.writeFileSync(at(poe2Root, rel), `${JSON.stringify(list)}\n`, "utf8");
  }
}

/** A directory holding the file set of `target`: stubs, and the list as a build writes it. */
export function writeSeaStubTree(dir, target) {
  const files = expectedSeaFiles(target);
  for (const rel of files) {
    fs.mkdirSync(path.dirname(at(dir, rel)), { recursive: true });
    const text = rel === SEA_FILE_LIST_NAME ? renderSeaFileList(files) : `stub:${rel}\n`;
    fs.writeFileSync(at(dir, rel), text, "utf8");
  }
}

function writeArchive(archive, dist, target) {
  if (archive.endsWith(".zip")) {
    writeReproducibleZip(archive, dist);
  } else {
    writeReproducibleTarGz(archive, collectTreeEntries(dist), seaExecutables(target));
  }
}

// One change to a stub tree and the way back. An added entry is removed with the top-level
// directory it came in; a changed or removed file gets its bytes back.
const adding = (rel, make) => (dist) => {
  make(at(dist, rel));
  return () => fs.rmSync(at(dist, rel.split("/")[0]), { recursive: true });
};
const changing = (rel, change) => (dist) => {
  const kept = fs.readFileSync(at(dist, rel));
  change(at(dist, rel));
  return () => fs.writeFileSync(at(dist, rel), kept);
};

const BOTH = [".zip", ".tar.gz"];
// A way a directory can drift from the set, the difference that must be named, the change, and
// the archives that can carry it: packing has to refuse every one, verify those it can see.
const DRIFTS = [
  [
    "an extra file",
    "unexpected file: stray.txt",
    adding("stray.txt", (full) => fs.writeFileSync(full, "stray\n")),
    BOTH,
  ],
  [
    "an extra file in a directory of its own",
    "unexpected file: extra/stray.txt",
    adding("extra/stray.txt", (full) => {
      fs.mkdirSync(path.dirname(full));
      fs.writeFileSync(full, "stray\n");
    }),
    BOTH,
  ],
  [
    "a missing file",
    "missing: assets/CHANGELOG.md",
    changing("assets/CHANGELOG.md", (full) => fs.rmSync(full)),
    BOTH,
  ],
  // The zip writer stores files only, so an empty directory reaches a tarball alone.
  [
    "an empty directory",
    "unexpected directory: leftover",
    adding("leftover", (full) => fs.mkdirSync(full)),
    [".tar.gz"],
  ],
  // No archive check reads what the list says, so this one stops at packing.
  [
    "a list that is out of date",
    `out of date: ${SEA_FILE_LIST_NAME}`,
    changing(SEA_FILE_LIST_NAME, (full) => fs.appendFileSync(full, "stray.txt\n")),
    [],
  ],
  // The archive writers refuse a link, so none reaches an archive from here. Windows lets only
  // a privileged process make one.
  ...(process.platform === "win32"
    ? []
    : [
        [
          "a link",
          "not a regular file: link",
          adding("link", (full) => fs.symlinkSync("LICENSE", full)),
          [],
        ],
      ]),
];

// Each drift has to be refused by packing, which reads the directory, and by verify, which reads
// the archive. The archive is written straight from the drifted directory, past the refusal of
// packing, and the sound one is put back afterwards.
function checkDrifts({ what, dist, archive, target, pack, verify }) {
  const sound = fs.readFileSync(archive);
  for (const [drift, found, change, carriedBy] of DRIFTS) {
    const undo = change(dist);
    try {
      const refusal = messageOf(pack);
      if (!refusal.includes(found)) {
        throw new Error(
          `Self-test: packing ${what} with ${drift} drew: ${refusal || "no refusal"}`,
        );
      }
      if (carriedBy.some((ending) => archive.endsWith(ending))) {
        writeArchive(archive, dist, target);
        expectProblem(`${what} with ${drift}`, verify(), found);
      }
    } finally {
      undo();
      fs.writeFileSync(archive, sound);
    }
  }
}

const ZIP_FILE = 0o100644;
const ZIP_DIRECTORY = 0o040755;
// A member appended by hand to a sound archive, the difference that must be named, its name, and
// its kind: the Unix mode a zip records for it (none: a zip cannot hold it) and the type flag of
// a tarball. Packing never meets these: a directory cannot hold a name twice or a path that
// leaves it, the archive writers refuse a link, and the zip writer stores no directory.
const CRAFTED_MEMBERS = [
  ["a member held twice", "listed twice: LICENSE", "LICENSE", ZIP_FILE, "0"],
  ["a symbolic link", "not a regular file: link", "link", 0o120777, "2"],
  ["a hard link", "not a regular file: link", "link", undefined, "1"],
  ["a directory of its own", "unexpected directory: leftover", "leftover/", ZIP_DIRECTORY, "5"],
  ["a path that leaves it", "unexpected file: ../stray.txt", "../stray.txt", ZIP_FILE, "0"],
];

// A sound archive with one more, empty member, written by hand: the archive writers store only
// what a directory can hold, and an archive from elsewhere is not bound by that.
function withMember(sound, isZip, name, unixMode, typeflag) {
  if (!isZip) {
    const tar = zlib.gunzipSync(sound);
    const header = buildTarHeader(name, 0o644, 0, typeflag);
    return zlib.gzipSync(Buffer.concat([tar.subarray(0, -1024), header, Buffer.alloc(1024)]));
  }
  const nameBytes = Buffer.from(name, "utf8");
  const endAt = sound.length - 22;
  const count = sound.readUInt16LE(endAt + 10) + 1;
  const directoryAt = sound.readUInt32LE(endAt + 16);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  // Made on Unix, so that the mode below is read as one.
  central.writeUInt16LE((3 << 8) | 20, 4);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE((unixMode << 16) >>> 0, 38);
  central.writeUInt32LE(directoryAt, 42);
  const end = Buffer.from(sound.subarray(endAt));
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(sound.readUInt32LE(endAt + 12) + central.length + nameBytes.length, 12);
  end.writeUInt32LE(directoryAt + local.length + nameBytes.length, 16);
  return Buffer.concat([
    sound.subarray(0, directoryAt),
    local,
    nameBytes,
    sound.subarray(directoryAt, endAt),
    central,
    nameBytes,
    end,
  ]);
}

// Members appended by hand reach an archive past packing, so verify alone has to name them.
function checkMembers({ what, archive, verify }) {
  const sound = fs.readFileSync(archive);
  const isZip = archive.endsWith(".zip");
  try {
    for (const [member, found, name, unixMode, typeflag] of CRAFTED_MEMBERS) {
      if (isZip && unixMode === undefined) {
        continue;
      }
      fs.writeFileSync(archive, withMember(sound, isZip, name, unixMode, typeflag));
      expectProblem(`${what} with ${member}`, verify(), found);
    }
    // An archive that cannot be read is one more problem to report, not the end of the report.
    fs.writeFileSync(archive, sound.subarray(0, 20));
    const unreadable = isZip ? "too small to be a valid .zip" : "is not a readable .tar.gz";
    expectProblem(`${what} cut short`, verify(), unreadable);
  } finally {
    fs.writeFileSync(archive, sound);
  }
}

function checkDemoLists(poe2Root) {
  writeDemoCheckout(poe2Root, DEMO_SEA_ASSETS, DEMO_MANIFEST);
  for (const [target, files, executables] of DEMO_SETS) {
    const computed = expectedSeaFiles({ ...target, poe2Root }).join(" ");
    const marked = seaExecutables(target).sort().join(" ");
    if (computed !== files || marked !== executables) {
      throw new Error(
        `Self-test: the file set of ${JSON.stringify(target)} is: ${computed}; executable: ${marked}`,
      );
    }
  }
  // Whoever holds a directory against the list reads it line by line, so its form is fixed.
  if (renderSeaFileList(["a", "b/c"]) !== "a\nb/c\n") {
    throw new Error("Self-test: the file list is not one path a line, each ended by a line feed");
  }
  for (const target of UNSTATED_TARGETS) {
    const unstated = messageOf(() => expectedSeaFiles(target));
    if (!/both windows and posixRuntime/.test(unstated)) {
      throw new Error(
        `Self-test: the target ${JSON.stringify(target)} drew: ${unstated || "no refusal"}`,
      );
    }
  }
  for (const [what, edit, refusal] of REFUSED_LISTS) {
    const seaAssets = structuredClone(DEMO_SEA_ASSETS);
    const manifest = structuredClone(DEMO_MANIFEST);
    edit(seaAssets, manifest);
    const brokenRoot = `${poe2Root}-broken`;
    writeDemoCheckout(brokenRoot, seaAssets, manifest);
    const message = messageOf(() =>
      expectedSeaFiles({ windows: false, posixRuntime: true, poe2Root: brokenRoot }),
    );
    if (!refusal.test(message)) {
      throw new Error(`Self-test: lists with ${what} drew: ${message || "no refusal"}`);
    }
  }
}

function checkDemoTrees(tmp, poe2Root) {
  for (const [name, target] of [
    ["demo.zip", { windows: true, posixRuntime: false, poe2Root }],
    ["demo.tar.gz", { windows: false, posixRuntime: true, poe2Root }],
  ]) {
    const dist = path.join(tmp, `${name}-dist`);
    const archive = path.join(tmp, name);
    writeSeaStubTree(dist, target);
    writeArchive(archive, dist, target);
    const verify = () => seaArchiveProblems(archive, target);
    const unsound = [messageOf(() => assertSeaDir(dist, target)), ...verify()].filter(Boolean);
    if (name.endsWith(".zip")) {
      // Other zip writers store directories as members, and one the set needs is no drift.
      const sound = fs.readFileSync(archive);
      fs.writeFileSync(archive, withMember(sound, true, "assets/", ZIP_DIRECTORY, "5"));
      unsound.push(...verify());
      fs.writeFileSync(archive, sound);
    }
    if (unsound.length > 0) {
      throw new Error(`Self-test: a sound ${name} and its directory drew: ${unsound.join("; ")}`);
    }
    const pack = () => assertSeaDir(dist, target);
    checkDrifts({ what: name, dist, archive, target, pack, verify });
    checkMembers({ what: name, archive, verify });
    // The right names are not enough for a tarball: each file that must run has to be marked so.
    const marked = seaExecutables(target);
    for (const rel of marked) {
      const others = marked.filter((other) => other !== rel);
      writeReproducibleTarGz(archive, collectTreeEntries(dist), others);
      const problems = verify();
      if (problems.length !== 1 || !problems[0].endsWith(`has no executable ${rel}`)) {
        throw new Error(
          `Self-test: ${name} with ${rel} not executable drew: ${problems.join("; ") || "no problem"}`,
        );
      }
    }
  }
}

// What a release archive of each kind holds and what it must not, stated here and not taken from
// a target. A stub tree is built from the target release-tools.mjs hands over, so the two agree
// even when that target is wrong: a tarball without the runtime or with the koffi addon, a zip
// with the runtime or without the addon.
const WINDOWS_ONLY = ["pob2.exe", "koffi.node"];
const POSIX_ONLY = ["pob2", ...DEMO_RUNTIME.split(" ")];
const RELEASE_KINDS = [
  [".zip", WINDOWS_ONLY, POSIX_ONLY],
  [".tar.gz", POSIX_ONLY, WINDOWS_ONLY],
];

/**
 * `packed` are the stub trees release-tools.mjs packed, each `[target, dist, archive, pack]`,
 * and `verify` is its check of the release they are in. The drift cases run through that pack
 * and that verify, so they also prove that both of them hold a tree against the file set.
 */
export function runSeaFileSetSelfTest(tmp, verify, packed = []) {
  const poe2Root = path.join(tmp, "demo-checkout");
  checkDemoLists(poe2Root);
  const release = { windows: false, posixRuntime: true, poe2Root };
  runSeaEmptyDirSelfTest(tmp, (dir) => writeSeaStubTree(dir, release));
  checkDemoTrees(tmp, poe2Root);
  for (const [target, dist, archive, pack] of packed) {
    const what = path.basename(archive);
    const files = expectedSeaFiles(target);
    const [, holds, lacks] = RELEASE_KINDS.find(([ending]) => what.endsWith(ending)) ?? [];
    const wrong = [
      ...(holds ?? ["a known kind of archive"]).filter((rel) => !files.includes(rel)),
      ...(lacks ?? []).filter((rel) => files.includes(rel)).map((rel) => `no ${rel}`),
    ];
    if (wrong.length > 0) {
      throw new Error(`Self-test: the release file set of ${what} needs: ${wrong.join(", ")}`);
    }
    checkDrifts({ what, dist, archive, target, pack, verify });
    checkMembers({ what, archive, verify });
  }
}
