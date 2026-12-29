# Attribution & Third-Party Notices (`pob4agents2` / `pob2`)

`pob4agents2` (`poe2/`, pure TypeScript `@pob4agents/*` monorepo, `poe2/assets/`, and standalone `pob2` Node SEA) is licensed under **GNU General Public License v3.0 only (`GPL-3.0-only`)**.
See `LICENSE` for the full text of the GNU General Public License version 3.

---

## 1. `lifan-builds/poe2brain` (`GPL-3.0-only`, GPLv3 §7(b) Attribution)

> **Based on poe2brain by lifan-builds (https://github.com/lifan-builds/poe2brain)**

- **Copyright**: Copyright (c) 2026 lifan-builds
- **License**: GNU General Public License v3.0 only (`GPL-3.0-only`)
- **Trade2 modifier valuation (2026-12-26)**: Adapted structured roll extraction and guest scoring
  from `src/poe2brain/trade/{trade2_client,ranking}.py` at
  [25a9b6b2](https://github.com/lifan-builds/poe2brain/tree/25a9b6b2b5d45df4c6ce200c1621a25f402bf00f/src/poe2brain/trade)
  for the TypeScript `@pob4agents/market` listing parser.
- **Trade2 socketed rune preservation (2026-12-28)**: Adapted socketed rune header extraction
  from `src/poe2brain/trade/item_parser.py` at
  [2aa82d16](https://github.com/lifan-builds/poe2brain/blob/2aa82d160839643521a53375e90ae59f2e63acc2/src/poe2brain/trade/item_parser.py)
  for the TypeScript `@pob4agents/market` PoB2 item text renderer.
- **Trade2 per-group weight bounds validation (2026-12-29)**: Adapted multi-group weighted-sum
  `min`/`max` bound extraction and post-fetch guest validation from
  `src/poe2brain/trade/{value_picks,ranking}.py` at
  [ace29f9b](https://github.com/lifan-builds/poe2brain/tree/ace29f9ba7f8c107310f4292ff800a0206a45d53/src/poe2brain/trade)
  for the TypeScript `@pob4agents/market` Guest L1 query pipeline.
- **Derived & Modified Assets (2026-11-26)**:
  - Crafting modifier weight tables (`poe2/assets/data/modsview_weights.json.gz`, `weights_overrides.json`) and crafting
    domain pool/rules ported to pure TypeScript modules (`@pob4agents/craft`) with Path of Exile 2 `0.5.0+` single-Crafted-mod
    enforcement and clean-room Bellman policy iteration.
  - Path of Exile 2 `0.5.5` verified mechanics fact cards (`poe2/assets/data/mechanics_facts.json`) and version-drift guardrails.
  - Pure TypeScript `poe.ninja` Protobuf / `NDIC\x02` decoding (`@pob4agents/build-import`) and waystone regex reference designs (`@pob4agents/solvers`).
- **Compliance Note**: `poe2/` carries no code from AGPL-3.0 or unlicensed third-party repositories, and
  no `poe2brain`-derived code is copied back into `poe1/cli/` (`GPL-3.0-or-later`).

---

## 2. `PathOfBuildingCommunity/PathOfBuilding-PoE2` (`MIT`)

`pob2` (`@pob4agents/lua-bridge` and `poe2/assets/lua/`) drives the upstream Path of Building Community Fork (PoE2) calculation engine headless at runtime
(fetched on demand by `pob2 bootstrap` / `pob2 update`, not redistributed inside this git repository) and
interoperates with its Lua data structures, `manifest.xml`, and `0.5.5+` calculation modules.

- **Repository**: https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2
- **License**: MIT License (Copyright (c) 2016 David Gowor and Path of Building Community contributors)

---

## 3. `ackness/pobr` (`MIT`)

The Path of Exile 2 CN WeGame character share-link import protocol (public read-only `wegame.pallas.poe2.Profile/*`
endpoints without cookies) references endpoint schemas documented in `ackness/pobr`.

- **Repository**: https://github.com/ackness/pobr
- **License**: MIT License

---

## 4. `Hsiung-Shao/PobTools-zh` (Runtime Bilingual Bridge & Dictionaries)

Runtime Simplified/Traditional Chinese translations (`Data/poe2/zh-rCN`, `Data/poe2/zh-rTW`) and bridge scripts
(`Data/bridge/bridge.lua`) are downloaded on demand at user bootstrap time from `PobTools-zh` releases and are
never committed into this repository.

- **Repository**: https://github.com/Hsiung-Shao/PobTools-zh

---

## 5. Additional Upstream Open-Source Data & Runtime Components

- **Node.js** (MIT License) & **koffi** (MIT License):
  Single Executable Application (SEA) runtime and native C FFI bindings to `PoE2/lua51.dll` on Windows.
- **LuaJIT** (`2460b3ff93a1c955de3d62cfc825de7d68dc272e`, MIT License) & **starwing/luautf8** (`0.1.6`, MIT License):
  Pinned POSIX runtime matching PoB2 `+=` / `..=` LuaJIT syntax.
- **Unicode Unihan Database** (`Unihan_Variants.txt`, Unicode License v3):
  Source for Traditional-to-Simplified character folding (`foldHan` in `@pob4agents/core`).
- **Upstream Community Data References**: `Kvan7/Exiled-Exchange-2` (MIT) and `repoe-fork/poe2` (MIT) as
  referenced by `poe2brain` data pipelines.

---

## 6. `pob4agents` Contributors

`pob2` shares the layered architecture, slim LuaJIT host pattern, CoW transaction design, and CI
supply-chain standards pioneered by `Path-of-Agents/pob4agents` and its contributors, including:

- `@exilemoulei`
- `@restartgr`
- `@Capoouo`
- `@luyahan` (`Lu Yahan`)
- `@looperhuang`
