# PoE2 Campaign Route

If the client language is unknown, ask one question before planning: English, Simplified Chinese, or Traditional Chinese? Skip the question when the user has already specified it. Use the answer for in-game names and show that language first in the regex file.

Identify the game version or league, starting class, campaign endpoint, main skills, and restrictions. Prefer the creator's campaign run, leveling notes, PoB, or character snapshots. Distinguish the starter setup, transition, and finished build. Preserve the core gem links when requested, and flag optional gems or upgrades that need more attributes, Spirit, or skill slots.

## 1. Build and export a staged PoB2 code

Use PoB2 and `pob2` to prepare and evaluate a tree for each campaign stage. Follow the parent skill's diagnostics, data-access, and red-text rules. Deliver a PoB2 import code with clearly named campaign stages. Create separate diagrams or passive-tree links only when explicitly requested. Prefer a connected progression with minimal refunds. Record the character level, gem tiers, and equipment needed at each transition.

Check the active tree, character level, skill set, item set, and weapon sets together. Read candidate passive modifiers before allocating them. Dual wielding, melee weapons, melee hits, strike skills, and projectile skills have distinct conditions. Compare trees at equal point budgets with comparable campaign gear. Check clear and boss skills separately, and report mechanics the engine does not model, such as some triggers or overlapping hits. Verify weapon compatibility, attributes, Spirit, skill slots, and gem availability after loading the build.

## 2. Choose ascendancy passives

Verify the ascendancy belongs to the requested class and matches the game version. Recommend the first and second trial allocations in order and explain why. When adapting a build to another class, identify which interactions depend on the original ascendancy. Label recommendations as modeled or inferred according to the evidence.

## 3. Write vendor search regexes

Deliver one UTF-8 vendor regex text file with three labeled sections: English (`intl`), Simplified Chinese (`cn`), and Traditional Chinese (`tw`). Include paste-ready searches for the same gear targets in each section so the player can choose their client language. Verify each locale against its own item base and modifier text. Use `pob2 regex starter --realm <realm>` for generic vendor checks and add build-specific terms where needed. Provide a combined line per locale when it fits the in-game limit and preserves the intended matches. Keep quotation marks, explain whether the player still needs to check the base type, and test representative matches when item text is available. Disclose whether the searches were tried in-game.

## 4. Export an in-game build file

Deliver a UTF-8 JSON `.build` file. Use a native exporter when available or implement the [GGG Build Planner format](https://www.pathofexile.com/developer/docs/game#buildplanner). Use version-matched [official passive tree data](https://github.com/grindinggear/poe2-skilltree-export) to map PoB node hashes to `PassiveSkills` IDs. Use game data IDs for skills and supports and `inventory_slots` for gear hints. Set `level_interval` for progression. Respect skill unlock levels and merge or keep stage-specific entries disjoint as appropriate. Document optional swaps and weapon-set assignments that the format cannot express.

Validate the JSON, identifiers, passive connectivity, and transition boundaries. Report static checks and any in-game load test separately. Link the `.build` and retain the PoB as an editable source.
