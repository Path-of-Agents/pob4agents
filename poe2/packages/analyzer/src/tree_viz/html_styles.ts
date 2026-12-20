// SPDX-License-Identifier: GPL-3.0-only

/**
 * Self-contained dark PoE2 stylesheet for Tier 1 zero-network interactive HTML.
 * Zero external font/CDN URLs.
 */
export const TREE_VIZ_HTML_STYLES = `*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:#0b0f17;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:13px}
#app{display:flex;flex-direction:column;width:100%;height:100%}
#topbar{display:flex;align-items:center;gap:10px;padding:8px 12px;background:#111827;border-bottom:1px solid #1f2937;flex-wrap:wrap;z-index:5}
.title-box{display:flex;flex-direction:column;min-width:160px;max-width:380px}
.title-main{font-size:14px;font-weight:700;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.title-sub{font-size:11px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tabs{display:flex;gap:6px;flex-wrap:wrap}
.tab-btn,.ctrl-btn{background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;transition:background .12s,border-color .12s}
.tab-btn:hover,.ctrl-btn:hover{background:#334155;color:#f8fafc}
.tab-btn.active{background:#b45309;border-color:#f59e0b;color:#fff;font-weight:600}
.controls{display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap}
#search{background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:4px 8px;width:190px;font-size:12px}
#search:focus{outline:none;border-color:#38bdf8}
#search-count{font-size:11px;color:#38bdf8;min-width:48px}
#stage{position:relative;flex:1;overflow:hidden;background:radial-gradient(circle at 50% 50%,#11192b 0%,#090d14 100%)}
#tree-canvas{display:block;width:100%;height:100%;cursor:grab}
#tree-canvas.dragging{cursor:grabbing}
#legend{position:absolute;right:12px;top:12px;width:248px;max-height:calc(100% - 24px);overflow-y:auto;background:rgba(15,23,42,.92);border:1px solid #334155;border-radius:8px;padding:10px;backdrop-filter:blur(4px)}
.leg-h{font-size:12px;font-weight:700;color:#fbbf24;margin-bottom:6px;border-bottom:1px solid #1e293b;padding-bottom:4px}
.leg-row{display:flex;align-items:center;gap:6px;margin:4px 0;font-size:11px;color:#cbd5e1}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block;flex-shrink:0}
.leg-note{margin-top:8px;padding:6px;border-radius:6px;background:rgba(127,29,29,.35);border:1px solid #ef4444;color:#fecaca;font-size:11px;line-height:1.4}
.leg-list{margin-top:8px;border-top:1px solid #1e293b;padding-top:6px;display:flex;flex-direction:column;gap:4px}
.leg-item{font-size:11px;color:#94a3b8;cursor:pointer;padding:2px 4px;border-radius:4px}
.leg-item:hover{background:#1e293b;color:#f8fafc}
#asc-panel{position:absolute;left:12px;bottom:12px;width:260px;height:210px;background:rgba(15,23,42,.94);border:1px solid #475569;border-radius:8px;display:none;flex-direction:column;overflow:hidden}
#asc-panel.open{display:flex}
#asc-head{display:flex;align-items:center;justify-content:space-between;padding:5px 8px;background:#1e293b;font-size:11px;font-weight:600;color:#fde68a}
#asc-canvas{flex:1;width:100%;height:100%;display:block}
#tooltip{position:absolute;pointer-events:none;display:none;max-width:300px;background:rgba(9,13,20,.96);border:1px solid #f59e0b;border-radius:8px;padding:8px 10px;box-shadow:0 8px 24px rgba(0,0,0,.6);z-index:20}
.tt-name{font-size:13px;font-weight:700;color:#fde68a}
.tt-en{font-size:11px;color:#94a3b8;margin-top:1px}
.tt-meta{font-size:11px;color:#38bdf8;margin-top:3px}
.tt-stats{margin-top:6px;padding-top:5px;border-top:1px solid #1e293b;display:flex;flex-direction:column;gap:2px}
.tt-stat{font-size:11px;color:#e2e8f0;line-height:1.35}
#status{position:absolute;left:12px;top:12px;background:rgba(15,23,42,.84);border:1px solid #1e293b;border-radius:6px;padding:4px 8px;font-size:11px;color:#94a3b8;pointer-events:none}`;
