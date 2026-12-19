// SPDX-License-Identifier: GPL-3.0-only
// Self-test of what a build may empty (emptySeaDir in sea-file-set.mjs), run with the file-set
// self-test by `release-tools.mjs --self-test`.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  emptySeaDir,
  SEA_BUILD_SCRATCH,
  SEA_DEFAULT_DIR,
  SEA_FILE_LIST_NAME,
} from "./sea-file-set.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = SEA_BUILD_SCRATCH.bundle;
const at = (dir, rel) => path.join(dir, ...rel.split("/"));

// The steps that fill a directory. RELEASE is the stub tree of a release, list included, which
// the caller knows how to write.
const RELEASE = (dir, writeRelease) => writeRelease(dir);
const file = (rel) => (dir) => {
  fs.mkdirSync(path.dirname(at(dir, rel)), { recursive: true });
  fs.writeFileSync(at(dir, rel), "not of a build\n", "utf8");
};
const directory = (rel) => (dir) => fs.mkdirSync(at(dir, rel));
const without = (rel) => (dir) => fs.rmSync(at(dir, rel), { recursive: true });
const listing = (text) => (dir) => fs.writeFileSync(at(dir, SEA_FILE_LIST_NAME), text, "utf8");
const otherLineEnds = (dir) => {
  const list = at(dir, SEA_FILE_LIST_NAME);
  fs.writeFileSync(list, fs.readFileSync(list, "utf8").replaceAll("\n", "\r\n"), "utf8");
};
const linkFor = (rel) => (dir) => {
  fs.rmSync(at(dir, rel), { force: true });
  fs.symlinkSync("ATTRIBUTION.md", at(dir, rel));
};
// A build writes its list as a file, so one that only leads to a list elsewhere is not one.
const linkedList = (dir) => {
  fs.writeFileSync(`${dir}-list`, "notes.txt\nsea-files.txt\n", "utf8");
  fs.symlinkSync(`${dir}-list`, at(dir, SEA_FILE_LIST_NAME));
};

const NO_LIST = "it holds no sea-files.txt of an earlier build";
const LIST_NOT_A_FILE = "its sea-files.txt is not a regular file";
const badList = (why) => `its sea-files.txt is not in the form a build writes: ${why}\nEmpty it`;
// A refusal that names this and nothing else: what the list does name must not be in it.
const only = (found) => `does not name what it holds:\n  ${found}\nEmpty it`;
// Lists that are not in the form a build writes, each beside the notes.txt it means to name, and
// the line a refusal must point at. Read loosely, each would have the build report or remove the
// wrong files.
const BAD_LISTS = [
  ["notes.txt\n", "it does not name itself"],
  [
    "../notes.txt\nnotes.txt\nsea-files.txt\n",
    'line 1 ("../notes.txt") is not a path inside the directory',
  ],
  ["notes.txt\r\nsea-files.txt\n", 'line 1 ("notes.txt\\r") has a carriage return'],
  ["sea-files.txt\nnotes.txt", 'line 2 ("notes.txt") is not ended by a line feed'],
];
// One file the list of a release does not name. A release unpacked beside other files carries a
// list too, so a list is not ownership. Named means named whole and where it is: not by the
// start of a listed name or by one with an ending, and not further down, where the top is not
// enough and where what a failed build leaves does not belong either.
const UNLISTED_FILES = [
  "notes.txt",
  ".notes",
  "LICENS",
  "LICENSE.txt",
  "assets/skill/notes.txt",
  `assets/${SCRATCH}`,
];
// Whose a directory is when it is not just one somebody named: the build's own, a link at the
// build's own path (it must not be emptied for where it leads), or the dist/sea of some other
// checkout, which is nobody's. Nobody's too are the directories around the build's own: the one
// beside it and the one inside it, whose paths start as its path does, and the one above it,
// which its path starts with. Only the whole path makes a directory the build's own.
const OWN = "own";
const LINK = "link";
const LOOKALIKE = "lookalike";
const BESIDE = "beside";
const INSIDE = "inside";
const ABOVE = "above";
// Where each directory of the checkout that has the build's own is, from the build's own.
const FROM_OWN = {
  [OWN]: ".",
  [LINK]: ".",
  [BESIDE]: "../sea2",
  [INSIDE]: "assets",
  [ABOVE]: "..",
};
// What a directory holds, what a refusal to empty it must say (nothing: it is emptied), and
// whose it is. Emptying is the one step that deletes, so a refusal must also leave every entry.
const EMPTYINGS = [
  ["nothing, not being there", [], undefined],
  ["a file and no list", [file("notes.txt")], NO_LIST],
  ["a home and no list", [file("Documents/thesis.txt"), file("photo.jpg")], NO_LIST],
  ["what a failed build leaves and no list", [file(SCRATCH)], NO_LIST],
  ...UNLISTED_FILES.map((rel) => [
    `a release beside ${rel}`,
    [RELEASE, file(rel)],
    only(`unexpected file: ${rel}`),
  ]),
  // A directory the list does not lead into is foreign as a whole, also when a part of a
  // listed path has its name, and also when a file a failed build leaves has it.
  [
    "a release beside a directory",
    [RELEASE, directory("skill")],
    only("unexpected directory: skill"),
  ],
  [
    "a release with a directory inside",
    [RELEASE, file("assets/mine/notes.txt")],
    only("unexpected directory: assets/mine"),
  ],
  [
    "a release beside a directory named as a build file",
    [RELEASE, directory(SCRATCH)],
    only(`unexpected directory: ${SCRATCH}`),
  ],
  [
    "a home under a list written by hand",
    [file("Documents/x"), file("Documents/thesis.txt"), listing("Documents/x\nsea-files.txt\n")],
    only("unexpected file: Documents/thesis.txt"),
  ],
  [
    "a release whose list has other line ends",
    [RELEASE, otherLineEnds],
    badList('line 1 ("ATTRIBUTION.md\\r") has a carriage return'),
  ],
  ...BAD_LISTS.map(([text, why]) => [
    `a list reading ${JSON.stringify(text)}`,
    [file("notes.txt"), listing(text)],
    badList(why),
  ]),
  [
    "an earlier build that failed half way",
    [RELEASE, without("pob2"), without("assets/ssot"), file(SCRATCH)],
    undefined,
  ],
  ["a file and no list, as the build's own", [file("notes.txt")], undefined, OWN],
  ["a file and no list, beside the build's own", [file("notes.txt")], NO_LIST, BESIDE],
  ["a file and no list, inside the build's own", [file("notes.txt")], NO_LIST, INSIDE],
  ["a file and no list, above the build's own", [file("notes.txt")], NO_LIST, ABOVE],
  ["a file and no list, in a dist/sea elsewhere", [file("notes.txt")], NO_LIST, LOOKALIKE],
  // Windows lets only a privileged process make a link.
  ...(process.platform === "win32"
    ? []
    : [
        ["a file and no list, behind a link", [file("notes.txt")], NO_LIST, LINK],
        ["a file beside a link to a list", [file("notes.txt"), linkedList], LIST_NOT_A_FILE],
        [
          "a release with a link for a file",
          [RELEASE, linkFor("LICENSE")],
          only("not a regular file: LICENSE"),
        ],
        [
          "a release beside a link named as a build file",
          [RELEASE, linkFor(SCRATCH)],
          only(`not a regular file: ${SCRATCH}`),
        ],
      ]),
];

// The module takes nobody's word for which directory is the build's own: it is the dist/sea of
// the checkout the module itself sits in. So the one way to have such a directory to empty here
// is a copy of the module in a made-up checkout, run on its own.
const RUN_COPY = "const m = await import(process.argv[1]); m.emptySeaDir(process.argv[2]);";
function moduleOfItsOwnCheckout(tmp) {
  const scripts = path.join(tmp, "own-checkout", "apps", "cli", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  for (const name of ["sea-file-set.mjs", "release-pack.mjs"]) {
    fs.copyFileSync(path.join(SCRIPTS_DIR, name), path.join(scripts, name));
  }
  // A module knows itself by its real path, and a temporary directory is often reached by a link.
  const real = fs.realpathSync(scripts);
  const href = pathToFileURL(path.join(real, "sea-file-set.mjs")).href;
  return {
    dir: path.join(real, "..", "dist", "sea"),
    empty: (dir) => {
      const args = ["--input-type=module", "-e", RUN_COPY, href, dir];
      const run = spawnSync(process.execPath, args, { encoding: "utf8" });
      return run.status === 0 ? "" : run.stderr || String(run.error ?? run.status);
    },
  };
}

function refusalOf(dir) {
  try {
    emptySeaDir(dir);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}

/** `writeRelease(dir)` writes the stub tree of a release, its list included, into `dir`. */
export function runSeaEmptyDirSelfTest(tmp, writeRelease) {
  const scratch = Object.values(SEA_BUILD_SCRATCH).join(" ");
  if (
    SEA_DEFAULT_DIR !== path.join(SCRIPTS_DIR, "..", "dist", "sea") ||
    scratch !== "cli.cjs sea-prep.blob sea-config.json"
  ) {
    throw new Error(
      `Self-test: a build's own directory is ${SEA_DEFAULT_DIR} and it leaves: ${scratch}`,
    );
  }
  const own = moduleOfItsOwnCheckout(tmp);
  const named = path.join(tmp, "out-dir");
  const lookalike = path.join(tmp, "elsewhere", "apps", "cli", "dist", "sea");
  const behind = path.join(tmp, "out-dir-behind-link");
  for (const [what, fill, refusedFor, whose] of EMPTYINGS) {
    const fromOwn = FROM_OWN[whose];
    const ofOwnCheckout = fromOwn !== undefined;
    const dir = ofOwnCheckout
      ? path.join(own.dir, fromOwn)
      : whose === LOOKALIKE
        ? lookalike
        : named;
    for (const used of [named, lookalike, path.dirname(own.dir), behind]) {
      fs.rmSync(used, { recursive: true, force: true });
    }
    const filled = whose === LINK ? behind : dir;
    for (const step of fill) {
      fs.mkdirSync(filled, { recursive: true });
      step(filled, writeRelease);
    }
    if (whose === LINK) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.symlinkSync(behind, dir);
    }
    const held = () => fs.readdirSync(dir, { recursive: true }).sort().join(" ");
    const before = fill.length > 0 ? held() : "";
    const refusal = ofOwnCheckout ? own.empty(dir) : refusalOf(dir);
    const after = held();
    const sound =
      refusedFor === undefined
        ? refusal === "" && after === ""
        : refusal.includes(refusedFor) && after === before;
    if (!sound) {
      throw new Error(
        `Self-test: emptying a directory with ${what} ${after === before ? "removed nothing" : "removed entries"} and drew: ${refusal || "no refusal"}`,
      );
    }
  }
}
