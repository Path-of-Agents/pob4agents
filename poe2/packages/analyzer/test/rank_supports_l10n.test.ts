// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveEffectiveSupportLocale,
  resolveSupportRowLocalization,
} from "../src/supports/rank_supports_l10n.js";

describe("support ranking Lua nameZh passthrough and strict locale reconciliation", () => {
  it("fills zhCn and localizedName from Lua nameZh when effectiveLocale is cn (with or without explicit realm)", () => {
    const resCnRealm = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "恒远魔蛊" },
      "Abiding Hex",
      { zhCn: "", zhTw: "永久咒術", localizedName: "Abiding Hex" },
      "cn",
      "cn",
    );
    assert.equal(resCnRealm.nameZh, "恒远魔蛊");
    assert.equal(resCnRealm.zhCn, "恒远魔蛊");
    assert.equal(resCnRealm.zhTw, "永久咒術");
    assert.equal(resCnRealm.localizedName, "恒远魔蛊");

    const resDefaultRealm = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "恒远魔蛊" },
      "Abiding Hex",
      { zhCn: "", zhTw: "", localizedName: "Abiding Hex" },
      "cn",
      undefined,
    );
    assert.equal(resDefaultRealm.zhCn, "恒远魔蛊");
    assert.equal(resDefaultRealm.zhTw, "");
    assert.equal(resDefaultRealm.localizedName, "恒远魔蛊");
  });

  it("never cross-contaminates zhCn or zhTw by guessing from realm when effectiveLocale is null or mismatched", () => {
    // Unknown effectiveLocale (e.g. transport adapter without getLocale and legacy Lua without lang)
    // with TW Lua nameZh and realm='cn' MUST NOT write TW into zhCn
    const unknownWithCnRealm = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "永久咒術" },
      "Abiding Hex",
      { zhCn: "", zhTw: "", localizedName: "Abiding Hex" },
      null,
      "cn",
    );
    assert.equal(unknownWithCnRealm.nameZh, "永久咒術");
    assert.equal(unknownWithCnRealm.zhCn, "");
    assert.equal(unknownWithCnRealm.zhTw, "");
    assert.equal(unknownWithCnRealm.localizedName, "Abiding Hex");

    // Unknown effectiveLocale with CN Lua nameZh and realm='tw' MUST NOT write CN into zhTw
    const unknownWithTwRealm = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "恒远魔蛊" },
      "Abiding Hex",
      { zhCn: "", zhTw: "", localizedName: "Abiding Hex" },
      null,
      "tw",
    );
    assert.equal(unknownWithTwRealm.zhCn, "");
    assert.equal(unknownWithTwRealm.zhTw, "");
    assert.equal(unknownWithTwRealm.localizedName, "Abiding Hex");

    // Explicit Lua zh-TW + caller realm='cn' MUST route nameZh only to zhTw, never zhCn
    const twLuaWithCnRealm = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "永久咒術" },
      "Abiding Hex",
      { zhCn: "", zhTw: "", localizedName: "Abiding Hex" },
      "tw",
      "cn",
    );
    assert.equal(twLuaWithCnRealm.nameZh, "永久咒術");
    assert.equal(twLuaWithCnRealm.zhCn, "");
    assert.equal(twLuaWithCnRealm.zhTw, "永久咒術");
    assert.equal(twLuaWithCnRealm.localizedName, "Abiding Hex");
  });

  it("preserves offline official CN meta and keeps intl localizedName English", () => {
    const res = resolveSupportRowLocalization(
      { name: "Thunderous Impact", nameZh: "雷霆冲击" },
      "Thunderous Impact",
      { zhCn: "雷霆冲击", zhTw: "雷霆衝擊", localizedName: "雷霆冲击" },
      "cn",
      "cn",
    );
    assert.equal(res.nameZh, "雷霆冲击");
    assert.equal(res.zhCn, "雷霆冲击");
    assert.equal(res.zhTw, "雷霆衝擊");
    assert.equal(res.localizedName, "雷霆冲击");

    const intlRes = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "恒远魔蛊" },
      "Abiding Hex",
      { zhCn: "恒远魔蛊", zhTw: "永久咒術", localizedName: "Abiding Hex" },
      "cn",
      "intl",
    );
    assert.equal(intlRes.nameZh, "恒远魔蛊");
    assert.equal(intlRes.localizedName, "Abiding Hex");
  });

  it("resolves effectiveLocale from Lua lang first without falling back when Lua reports en", () => {
    assert.equal(resolveEffectiveSupportLocale({ lang: "zh-CN" }, undefined), "cn");
    assert.equal(resolveEffectiveSupportLocale({ lang: "zh-TW" }, "zh-CN"), "tw");
    assert.equal(resolveEffectiveSupportLocale({ lang: "en" }, "zh-CN"), null);
    assert.equal(resolveEffectiveSupportLocale({}, "zh-CN"), "cn");
    assert.equal(resolveEffectiveSupportLocale({}, undefined), null);
  });

  it("ignores identity English nameZh echoes from Lua", () => {
    const res = resolveSupportRowLocalization(
      { name: "Future Support", nameZh: "Future Support" },
      "Future Support",
      undefined,
      "cn",
      undefined,
    );
    assert.equal(res.nameZh, undefined);
    assert.equal(res.zhCn, "");
    assert.equal(res.localizedName, "Future Support");
  });
});
