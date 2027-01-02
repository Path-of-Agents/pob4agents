// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import {
  callModernTool,
  createStatefulTestWorker,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

const RICH_VET_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="98" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Notes>Reference guide https://example.org/guide-demo</Notes>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="10,20,30">
      <Sockets>
        <Socket nodeId="46882" itemId="3"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Grim Cleaver
Broadsword
Implicits: 0
Adds 40 to 80 Physical Damage</Item>
    <Item id="2">Rarity: UNIQUE
Temporalis
Silk Robe
Implicits: 0
Skills have -2 seconds to Cooldown</Item>
    <Item id="3">Rarity: UNIQUE
Undying Hate
Timeless Jewel
Implicits: 0
Historic
Passives in radius are Conquered by the Abyssals</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Earthshatter" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Rakiata&apos;s Flow" level="1" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true"><Gem nameSpec="Leap Slam" level="20" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Herald of Ash" level="20" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Wind Dancer" level="20" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Ancestral Cry" level="20" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Seismic Cry" level="20" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Infernal Cry" level="20" enabled="true"/></Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

describe("MCP poe2_import_build and poe2_diagnose_build vetCard integration", () => {
  it("surfaces real redTextGate on import vetCard and full pre-compression XML barriers/unpriced/truncation on diagnose vetCard with zero raw gateKey or URLs", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-vet-card-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({
      config,
      authenticateRequest: tenantAuthMiddleware,
      workerFactory: (id) =>
        createStatefulTestWorker(id, {
          redTextItems: [
            {
              slot: "Body Armour",
              itemName: "Temporalis",
              rarity: "UNIQUE",
              inWeaponSetActive: true,
              line: "Gain 25% of Damage as Extra Chaos Damage",
            },
          ],
        }),
    });

    try {
      // 1. P1-6: poe2_import_build vetCard receives real redTextGate from cached.redTextState
      const imp = await callModernTool(server, "token-alice", "poe2_import_build", {
        source: RICH_VET_XML,
      });
      assert.equal(imp.isError, false, JSON.stringify(imp.payload));
      assert.equal(typeof imp.payload.vetCard, "string");
      assert.ok(isRecord(imp.payload.redTextGate));
      const realGateKey =
        typeof imp.payload.redTextGate.gateKey === "string" ? imp.payload.redTextGate.gateKey : "";
      assert.match(realGateKey, /^[0-9a-f]{12}$/);
      const importCard = String(imp.payload.vetCard);
      assert.ok(
        importCard.includes("红字停闸"),
        `import vetCard missed redTextGate: ${importCard}`,
      );
      assert.equal(importCard.includes(realGateKey), false, "import vetCard leaked raw gateKey");
      assert.doesNotMatch(importCard, /https?:\/\//i);
      assert.doesNotMatch(importCard, /\b[a-z0-9-]+\.(?:org|com|cn|tw|in|ninja)\b/i);
      assert.equal(importCard.includes("--red-text-ack"), false);
      assert.equal(/gateKey/i.test(importCard), false);
      assert.ok(Buffer.byteLength(importCard, "utf8") <= 900);

      // 2. P1-5: poe2_diagnose_build vetCard receives full cached.xml (barriers, unpriced, skill trunc)
      const diag = await callModernTool(server, "token-alice", "poe2_diagnose_build", {
        build_id: String(imp.payload.build_id),
      });
      assert.equal(diag.isError, false, JSON.stringify(diag.payload));
      assert.equal(typeof diag.payload.vetCard, "string");
      const diagCard = String(diag.payload.vetCard);
      assert.ok(diagCard.includes("红字停闸"), `diagnose vetCard missed redTextGate: ${diagCard}`);
      assert.equal(diagCard.includes(realGateKey), false, "diagnose vetCard leaked raw gateKey");
      assert.ok(
        diagCard.includes("Undying Hate") ||
          diagCard.includes("Temporalis") ||
          diagCard.includes("未定价清单"),
        `diagnose vetCard lacked full-XML barriers/unpriced items: ${diagCard}`,
      );
      assert.doesNotMatch(diagCard, /https?:\/\//i);
      assert.doesNotMatch(diagCard, /\b[a-z0-9-]+\.(?:org|com|cn|tw|in|ninja)\b/i);
      assert.equal(diagCard.includes("--red-text-ack"), false);
      assert.equal(/gateKey/i.test(diagCard), false);
      assert.ok(Buffer.byteLength(diagCard, "utf8") <= 900);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
