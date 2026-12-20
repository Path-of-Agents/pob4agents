// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveSupportRowLocalization } from "../src/supports/rank_supports_l10n.js";

describe("support ranking Lua nameZh passthrough and locale reconciliation", () => {
  it("fills zhCn and localizedName from Lua nameZh under zh-CN when offline meta lacks CN translation", () => {
    const res = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "恒远魔蛊" },
      "Abiding Hex",
      { zhCn: "", zhTw: "永久咒術", localizedName: "Abiding Hex" },
      "cn",
      "cn",
    );
    assert.equal(res.nameZh, "恒远魔蛊");
    assert.equal(res.zhCn, "恒远魔蛊");
    assert.equal(res.zhTw, "永久咒術");
    assert.equal(res.localizedName, "恒远魔蛊");
  });

  it("preserves offline official CN meta and passes through Lua nameZh without mutating zhTw", () => {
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
  });

  it("routes zh-TW Lua nameZh only into zhTw and keeps intl localizedName English", () => {
    const twRes = resolveSupportRowLocalization(
      { name: "Abiding Hex", nameZh: "永久咒術" },
      "Abiding Hex",
      { zhCn: "", zhTw: "", localizedName: "Abiding Hex" },
      "tw",
      "tw",
    );
    assert.equal(twRes.nameZh, "永久咒術");
    assert.equal(twRes.zhCn, "");
    assert.equal(twRes.zhTw, "永久咒術");
    assert.equal(twRes.localizedName, "永久咒術");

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
