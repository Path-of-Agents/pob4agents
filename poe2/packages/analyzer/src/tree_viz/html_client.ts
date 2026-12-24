// SPDX-License-Identifier: GPL-3.0-only

/**
 * Browser Canvas2D geometry & rendering core for Tier 1 zero-network interactive HTML.
 * Paired with `TREE_VIZ_HTML_CLIENT_UI` inside a single IIFE by `html_renderer.ts`.
 * Invariants:
 * - Zero `innerHTML` anywhere.
 * - Strict hex color whitelist (`safeCol`) on all scene-supplied colors.
 * - Finite-coordinate guards on `buildArc` / `buildGroupArc` (including same-group same-orbit arcs).
 * - Every batched Canvas2D `ctx.arc(...)` is preceded by explicit `ctx.moveTo(arcStartX, arcStartY)`.
 */
export const TREE_VIZ_HTML_CLIENT_CORE = `(function(){
"use strict";
var rawEl=document.getElementById("tree-viz-data");
if(!rawEl)return;
var D=JSON.parse(rawEl.textContent||"{}");
var S=D.S||[],T=D.T||[],R=D.R||[],N=D.N||[],E=D.E||[];
var SENTINEL=2147483647;
var HEX_RE=/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
function safeCol(c,fb){return typeof c==="string"&&HEX_RE.test(c)?c:fb;}

var byId=new Map();
var idxNodes=N.map(function(a,i){
  var o={i:i,id:a[0],x:a[1],y:a[2],k:a[3],en:S[a[4]]||"",zh:a[5]>=0?(S[a[5]]||""):"",st:a[6]>=0?(T[a[6]]||[]):[],fl:a[7]||0};
  byId.set(o.id,o);
  return o;
});

function finalizeArc(x1,y1,x2,y2,cx,cy,r){
  if(!Number.isFinite(cx)||!Number.isFinite(cy)||!Number.isFinite(r)||r<=0)return null;
  var a1=Math.atan2(y1-cy,x1-cx),a2=Math.atan2(y2-cy,x2-cx);
  if(!Number.isFinite(a1)||!Number.isFinite(a2))return null;
  if(a1>a2){var t=a1;a1=a2;a2=t;}
  var da=a2-a1;
  if(da>=Math.PI){var u=a1;a1=a2;a2=u;da=Math.PI*2-da;}
  var sx=cx+r*Math.cos(a1),sy=cy+r*Math.sin(a1);
  if(!Number.isFinite(sx)||!Number.isFinite(sy))return null;
  return {cx:cx,cy:cy,r:r,a1:a1,a2:a1+da,sx:sx,sy:sy};
}

function buildArc(x1,y1,x2,y2,orb,gcx,gcy,gr){
  if(!Number.isFinite(x1)||!Number.isFinite(y1)||!Number.isFinite(x2)||!Number.isFinite(y2))return null;
  if(gr&&Number.isFinite(gcx)&&Number.isFinite(gcy)&&Number.isFinite(gr)&&gr>0){
    var gd=Math.hypot(x2-x1,y2-y1);
    return gd>1e-6?finalizeArc(x1,y1,x2,y2,gcx,gcy,gr):null;
  }
  if(!Number.isInteger(orb)||!orb||orb===SENTINEL)return null;
  var ao=Math.abs(orb);
  if(ao>=R.length)return null;
  var r=R[ao];
  if(!Number.isFinite(r)||r<=0)return null;
  var dx=x2-x1,dy=y2-y1,d2=dx*dx+dy*dy,d=Math.sqrt(d2);
  if(!Number.isFinite(d)||d<=1e-6||d>=r*2)return null;
  var rad=r*r-d2/4;
  if(!Number.isFinite(rad)||rad<0)return null;
  var perp=Math.sqrt(rad)*(orb>0?1:-1);
  var cx=x1+dx/2+perp*(dy/d),cy=y1+dy/2-perp*(dx/d);
  return finalizeArc(x1,y1,x2,y2,cx,cy,r);
}

var edges=E.map(function(e){
  var a=idxNodes[e[0]],b=idxNodes[e[1]],orb=e.length>2?e[2]:0;
  var arc=e.length>5?buildArc(a.x,a.y,b.x,b.y,0,e[3],e[4],e[5]):buildArc(a.x,a.y,b.x,b.y,orb);
  return {a:a,b:b,arc:arc};
});

var views=D.tabs&&D.tabs.length?D.tabs:[D.rootView];
var activeIdx=Math.max(0,views.findIndex(function(v){return v.id===D.activeTabId;}));
if(activeIdx<0)activeIdx=0;

var canvas=document.getElementById("tree-canvas");
var ctx=canvas.getContext("2d");
var tooltip=document.getElementById("tooltip");
var statusEl=document.getElementById("status");
var legendEl=document.getElementById("legend");
var tabsEl=document.getElementById("tabs");
var searchEl=document.getElementById("search");
var searchCountEl=document.getElementById("search-count");
var ascPanel=document.getElementById("asc-panel");
var ascCanvas=document.getElementById("asc-canvas");
var ascHeadTitle=document.getElementById("asc-title");
var ascToggleBtn=document.getElementById("btn-asc");

var cam={x:0,y:0,z:0.04};
var hoverNode=null;
var searchHits=new Set();
var dragging=false,dragX=0,dragY=0;
var dpr=window.devicePixelRatio||1;

function curView(){return views[activeIdx]||D.rootView;}
function worldToScreen(wx,wy){
  var w=canvas.width/dpr,h=canvas.height/dpr;
  return {x:(wx-cam.x)*cam.z+w/2,y:(wy-cam.y)*cam.z+h/2};
}
function screenToWorld(sx,sy){
  var w=canvas.width/dpr,h=canvas.height/dpr;
  return {x:(sx-w/2)/cam.z+cam.x,y:(sy-h/2)/cam.z+cam.y};
}
function fitBounds(b){
  var w=Math.max(200,canvas.width/dpr-260),h=Math.max(200,canvas.height/dpr-40);
  var bw=Math.max(1200,b.maxX-b.minX),bh=Math.max(1200,b.maxY-b.minY);
  cam.x=(b.minX+b.maxX)/2;
  cam.y=(b.minY+b.maxY)/2;
  cam.z=Math.max(0.015,Math.min(0.45,Math.min(w/bw,h/bh)*0.88));
}
function computeViewFocusBounds(v){
  var ids=[];
  if(v.focus&&v.focus.length)ids=v.focus;
  else if(v.diff&&(v.diff.added.length||v.diff.removed.length))ids=v.diff.added.concat(v.diff.removed);
  else if(v.jewels&&v.jewels.length){
    var minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9,ok=false;
    v.jewels.forEach(function(j){
      if(j.cx!==undefined&&j.cy!==undefined){
        var rr=(j.outR||j.r||1400)+350;
        minX=Math.min(minX,j.cx-rr);maxX=Math.max(maxX,j.cx+rr);
        minY=Math.min(minY,j.cy-rr);maxY=Math.max(maxY,j.cy+rr);
        ok=true;
      }else if(j.targets){j.targets.forEach(function(id){ids.push(id);});}
    });
    if(ok&&!ids.length)return {minX:minX,maxX:maxX,minY:minY,maxY:maxY};
  }
  if(!ids.length&&v.paths&&v.paths.length){v.paths.forEach(function(p){p.ids.forEach(function(id){ids.push(id);});});}
  if(!ids.length)return D.mainBounds;
  var x0=1e9,x1=-1e9,y0=1e9,y1=-1e9,found=0;
  ids.forEach(function(id){
    var n=byId.get(id);
    if(!n)return;
    x0=Math.min(x0,n.x);x1=Math.max(x1,n.x);y0=Math.min(y0,n.y);y1=Math.max(y1,n.y);found++;
  });
  if(!found)return D.mainBounds;
  var pad=1200;
  return {minX:x0-pad,maxX:x1+pad,minY:y0-pad,maxY:y1+pad};
}
function drawStar(c,x,y,r,color){
  c.save();c.beginPath();
  for(var i=0;i<10;i++){
    var ang=-Math.PI/2+i*Math.PI/5;
    var rad=i%2===0?r:r*0.46;
    var px=x+Math.cos(ang)*rad,py=y+Math.sin(ang)*rad;
    if(i===0)c.moveTo(px,py);else c.lineTo(px,py);
  }
  c.closePath();c.fillStyle=safeCol(color,"#facc15");c.fill();c.lineWidth=1.5;c.strokeStyle="#090d14";c.stroke();c.restore();
}
function render(){
  var w=canvas.width/dpr,h=canvas.height/dpr;
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  var v=curView();
  var allocSet=new Set(v.alloc||[]);
  var addSet=new Set(v.diff?v.diff.added:[]);
  var remSet=new Set(v.diff?v.diff.removed:[]);
  var keptSet=new Set(v.diff?v.diff.kept:[]);
  var ws1=new Set(v.ws?v.ws.ws1:[]),ws2=new Set(v.ws?v.ws.ws2:[]),ws3=new Set(v.ws?v.ws.ws3:[]);
  var anointSet=new Set(D.anoints||[]);
  var ringHitSet=new Set();
  (v.jewels||[]).forEach(function(j){if(j.hits)j.hits.forEach(function(id){ringHitSet.add(id);});});

  ctx.save();
  ctx.translate(w/2,h/2);
  ctx.scale(cam.z,cam.z);
  ctx.translate(-cam.x,-cam.y);

  ctx.beginPath();
  for(var i=0;i<edges.length;i++){
    var e=edges[i];
    if(e.arc){
      ctx.moveTo(e.arc.sx,e.arc.sy);
      ctx.arc(e.arc.cx,e.arc.cy,e.arc.r,e.arc.a1,e.arc.a2,false);
    }else{
      ctx.moveTo(e.a.x,e.a.y);
      ctx.lineTo(e.b.x,e.b.y);
    }
  }
  ctx.strokeStyle="rgba(100,116,139,0.28)";
  ctx.lineWidth=Math.max(12,1.2/cam.z);
  ctx.stroke();

  function drawEdgeSubset(matchFn,color,lw){
    ctx.beginPath();
    for(var i=0;i<edges.length;i++){
      var e=edges[i];
      if(!matchFn(e.a.id,e.b.id))continue;
      if(e.arc){
        ctx.moveTo(e.arc.sx,e.arc.sy);
        ctx.arc(e.arc.cx,e.arc.cy,e.arc.r,e.arc.a1,e.arc.a2,false);
      }else{
        ctx.moveTo(e.a.x,e.a.y);
        ctx.lineTo(e.b.x,e.b.y);
      }
    }
    ctx.strokeStyle=safeCol(color,"#eab308");ctx.lineWidth=lw;ctx.stroke();
  }
  var hiW=Math.max(24,2.4/cam.z);
  drawEdgeSubset(function(a,b){return allocSet.has(a)&&allocSet.has(b);},"#eab308",hiW);
  drawEdgeSubset(function(a,b){return keptSet.has(a)&&keptSet.has(b);},"#ca8a04",hiW);
  drawEdgeSubset(function(a,b){return ws1.has(a)&&ws1.has(b);},"#ef4444",hiW*1.15);
  drawEdgeSubset(function(a,b){return ws2.has(a)&&ws2.has(b);},"#22c55e",hiW*1.15);
  drawEdgeSubset(function(a,b){return ws3.has(a)&&ws3.has(b);},"#818cf8",hiW*1.15);
  drawEdgeSubset(function(a,b){return addSet.has(a)||addSet.has(b)?(addSet.has(a)||allocSet.has(a)||keptSet.has(a))&&(addSet.has(b)||allocSet.has(b)||keptSet.has(b)):false;},"#22c55e",hiW*1.25);
  drawEdgeSubset(function(a,b){return remSet.has(a)||remSet.has(b)?(remSet.has(a)||keptSet.has(a))&&(remSet.has(b)||keptSet.has(b)):false;},"#ef4444",hiW*1.15);

  (v.paths||[]).forEach(function(p){
    if(p.ids.length<2)return;
    ctx.save();
    if(p.dashed)ctx.setLineDash([70,50]);
    ctx.beginPath();
    for(var k=0;k<p.ids.length-1;k++){
      var na=byId.get(p.ids[k]),nb=byId.get(p.ids[k+1]);
      if(!na||!nb)continue;
      ctx.moveTo(na.x,na.y);ctx.lineTo(nb.x,nb.y);
    }
    ctx.strokeStyle=safeCol(p.color,"#fb923c");ctx.lineWidth=hiW*1.4;ctx.stroke();
    ctx.restore();
  });

  (v.jewels||[]).forEach(function(j){
    ctx.save();
    if(j.kind==="controlled_metamorphosis"){
      ctx.beginPath();
      ctx.moveTo(j.cx+j.outR,j.cy);ctx.arc(j.cx,j.cy,j.outR,0,Math.PI*2,false);
      if(j.inR>0){ctx.moveTo(j.cx+j.inR,j.cy);ctx.arc(j.cx,j.cy,j.inR,0,Math.PI*2,true);}
      ctx.fillStyle="rgba(245,158,11,0.14)";ctx.fill("evenodd");
      ctx.beginPath();ctx.moveTo(j.cx+j.outR,j.cy);ctx.arc(j.cx,j.cy,j.outR,0,Math.PI*2,false);
      ctx.strokeStyle=safeCol(j.color,"#f59e0b");ctx.lineWidth=Math.max(22,2/cam.z);ctx.stroke();
      if(j.inR>0){
        ctx.beginPath();ctx.moveTo(j.cx+j.inR,j.cy);ctx.arc(j.cx,j.cy,j.inR,0,Math.PI*2,false);
        ctx.setLineDash([80,50]);ctx.stroke();ctx.setLineDash([]);
      }
      if(j.path&&j.path.length>1){
        ctx.beginPath();
        for(var m=0;m<j.path.length-1;m++){
          var pa=byId.get(j.path[m]),pb=byId.get(j.path[m+1]);
          if(pa&&pb){ctx.moveTo(pa.x,pa.y);ctx.lineTo(pb.x,pb.y);}
        }
        ctx.strokeStyle="#38bdf8";ctx.lineWidth=hiW*1.3;ctx.stroke();
      }
    }else if(j.kind==="time_lost"||j.kind==="against_the_darkness"||j.kind==="from_nothing"||j.kind==="entwined_realities"||j.kind==="undying_hate"){
      ctx.beginPath();ctx.moveTo(j.cx+j.r,j.cy);ctx.arc(j.cx,j.cy,j.r,0,Math.PI*2,false);
      ctx.fillStyle=j.kind==="undying_hate"?"rgba(239,68,68,0.12)":j.kind==="from_nothing"?"rgba(236,72,153,0.14)":j.kind==="entwined_realities"?"rgba(20,184,166,0.14)":"rgba(56,189,248,0.12)";
      ctx.fill();
      ctx.strokeStyle=safeCol(j.color,"#38bdf8");
      ctx.lineWidth=Math.max(22,2/cam.z);
      if(j.kind==="undying_hate"||j.kind==="entwined_realities")ctx.setLineDash([90,55]);
      ctx.stroke();ctx.setLineDash([]);
    }
    ctx.restore();
  });

  (v.hotspots||[]).forEach(function(hs){
    hs.ids.forEach(function(id){
      var n=byId.get(id);
      if(!n)return;
      ctx.beginPath();ctx.moveTo(n.x+95,n.y);ctx.arc(n.x,n.y,95,0,Math.PI*2,false);
      ctx.fillStyle="rgba(250,204,21,0.28)";ctx.fill();
    });
  });

  for(var i=0;i<idxNodes.length;i++){
    var n=idxNodes[i];
    var r=n.k===2?82:n.k===3?56:n.k===4?58:n.k===0?115:30;
    var fill="#334155",stroke="#64748b";
    if(n.k===2){fill="#451a03";stroke="#f59e0b";}
    else if(n.k===3){fill="#1e293b";stroke="#94a3b8";}
    else if(n.k===4){fill="#1e1b4b";stroke="#38bdf8";}
    else if(n.k===0){fill="#1f2937";stroke="#e2e8f0";}
    if(ringHitSet.has(n.id)){fill="#78350f";stroke="#fbbf24";}
    if(allocSet.has(n.id)||keptSet.has(n.id)){fill="#eab308";stroke="#fef08a";}
    if(ws1.has(n.id)){fill="#ef4444";stroke="#fecaca";}
    if(ws2.has(n.id)){fill="#22c55e";stroke="#bbf7d0";}
    if(ws3.has(n.id)){fill="#818cf8";stroke="#e0e7ff";}
    if(addSet.has(n.id)){fill="#16a34a";stroke="#86efac";}
    if(remSet.has(n.id)){fill="#dc2626";stroke="#fca5a5";}
    if(searchHits.has(n.id)){stroke="#38bdf8";r=Math.max(r,68);}
    ctx.beginPath();
    ctx.moveTo(n.x+r,n.y);
    ctx.arc(n.x,n.y,r,0,Math.PI*2,false);
    ctx.fillStyle=fill;ctx.fill();
    ctx.lineWidth=Math.max(10,1.2/cam.z);ctx.strokeStyle=stroke;ctx.stroke();
  }

  var starIds=new Set(anointSet);
  (v.jewels||[]).forEach(function(j){if((j.kind==="anoint"||j.kind==="megalomaniac")&&j.targets)j.targets.forEach(function(id){starIds.add(id);});});
  starIds.forEach(function(id){var n=byId.get(id);if(n)drawStar(ctx,n.x,n.y,110,"#facc15");});

  ctx.restore();
  renderCalloutsOverlay(v,w,h);
  statusEl.textContent="PoE2 "+D.treeVersion+" | 缩放 "+(cam.z*100).toFixed(1)+"% | 节点 "+idxNodes.length;
}`;
