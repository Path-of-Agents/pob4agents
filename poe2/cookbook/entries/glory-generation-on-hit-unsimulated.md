---
slug: glory-generation-on-hit-unsimulated
title: "Glory is not modeled: neither its generation on hit nor on kill"
title_zh: "荣耀既不能被击中时产生、也不能被击杀时产生，PoB2 完全未建模"
category: combat
severity: advisory
status: active
triggers:
  items: ["gladiator armour", "runeforged gladiator armour", "jade club"]
misconception: "Treating a body armour or mace that generates Glory as if it gave nothing, because PoB2 has no Glory resource at all."
misconception_zh: "把能产生荣耀的护甲或钉锤当成没有收益，因为 PoB2 根本没有荣耀这个资源。"
summary: "PoB2 has no Glory resource at all: neither the on-hit nor the on-kill generation line parses, so a build that banks Glory shows no trace of it. The whole generation side of the resource is missing, not one line."
summary_zh: "PoB2 完全没有荣耀这个资源：击中产生与击杀产生两条都解析不出，依赖荣耀的构筑在面板上完全看不到痕迹；缺的是整个资源的产生侧，而不是某一行。"
evidence_tier: engine_verified
patch_verified: "1.0.0"
verified_at: "2026-12-22"
contributor: "sdwjh"
sources:
  - type: pob2_lua
    ref: "PoB2 Data/ModCache.lua:8073"
    note: "1.0 pin: 'Generate 1 Glory when Hit by an Enemy' caches as nil, and a live parse reproduces it"
  - type: pob2_lua
    ref: "PoB2 Data/Bases/body.lua:2095,2404"
    note: "1.0 pin: body armour implicits carry the Glory-on-hit line"
  - type: pob2_lua
    ref: "PoB2 Data/Bases/mace.lua:107,480"
    note: "1.0 pin: mace implicits carry 'Generate 1 Glory when you kill an enemy', equally unmodeled"
---

## 详细实测说明 / Detailed Notes

1. **PoB2 引擎侧（1.0 pin 复核）**：`Data/ModCache.lua:8073` 缓存为 nil；
   实测 `parseMod()` 同样返回 nil。`Modules/ModParser.lua` 里**没有任何 `glory` 字符串**，
   引擎里也没有荣耀这个 stat。
2. **两处来源都没建模**：击中产生（`Data/Bases/body.lua:2095,2404` 护甲隐词）与
   击杀产生（`Data/Bases/mace.lua:107,480` 钉锤隐词）都不生效。
3. **实战含义**：荣耀是战吼/旗帜类技能消耗的资源。靠"被击中产生 1 点"或"击杀产生 1 点"
   等于让这些技能**永久充能**——PoB2 既不算产生也不算消耗。
4. **为何是 advisory 而非 gate**：它属于**整套资源系统缺失**，
   单列一条会让人以为只要修这一行就够了；作为"荣耀整套未建模"的一个提示更准确。