// SPDX-License-Identifier: GPL-3.0-only

/**
 * Self-contained browser Canvas2D renderer for Tier 1 zero-network interactive HTML.
 * Security & rendering invariants:
 * - Zero `innerHTML` anywhere (all DOM nodes use `createElement` + `textContent`).
 * - Every batched Canvas2D `ctx.arc(...)` is preceded by an explicit `ctx.moveTo(arcStartX, arcStartY)`.
 * - Main viewport stays locked to main-tree bounds (`[-13200, 13200]`); ascendancy islands render
 *   exclusively inside the toggleable corner panel.
 */
export const TREE_VIZ_HTML_CLIENT = `(function(){
"use strict";
var rawEl=document.getElementById("tree-viz-data");
if(!rawEl)return;
var D=JSON.parse(rawEl.textContent||"{}");
var S=D.S||[],T=D.T||[],R=D.R||[],N=D.N||[],E=D.E||[];
var SENTINEL=2147483647;
var byId=new Map();
var idxNodes=N.map(function(a,i){
  var o={i:i,id:a[0],x:a[1],y:a[2],k:a[3],en:S[a[4]]||"",zh:a[5]>=0?(S[a[5]]||""):"",st:a[6]>=0?(T[a[6]]||[]):[],fl:a[7]||0};
  byId.set(o.id,o);
  return o;
});

function buildArc(x1,y1,x2,y2,orb){
  if(!orb||orb===SENTINEL)return null;
  var ao=Math.abs(orb);
  if(ao>=R.length)return null;
  var r=R[ao];
  if(!r||r<=0)return null;
  var dx=x2-x1,dy=y2-y1,d2=dx*dx+dy*dy,d=Math.sqrt(d2);
  if(d<=1e-6||d>=r*2)return null;
  var rad=r*r-d2/4;
  if(rad<0)return null;
  var perp=Math.sqrt(rad)*(orb>0?1:-1);
  var cx=x1+dx/2+perp*(dy/d),cy=y1+dy/2-perp*(dx/d);
  var a1=Math.atan2(y1-cy,x1-cx),a2=Math.atan2(y2-cy,x2-cx);
  if(a1>a2){var t=a1;a1=a2;a2=t;}
  var da=a2-a1;
  if(da>=Math.PI){var u=a1;a1=a2;a2=u;da=Math.PI*2-da;}
  return {cx:cx,cy:cy,r:r,a1:a1,a2:a1+da,sx:cx+r*Math.cos(a1),sy:cy+r*Math.sin(a1)};
}

var edges=E.map(function(e){
  var a=idxNodes[e[0]],b=idxNodes[e[1]],orb=e.length>2?e[2]:0;
  return {a:a,b:b,arc:buildArc(a.x,a.y,b.x,b.y,orb)};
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

function resize(){
  var rect=canvas.getBoundingClientRect();
  canvas.width=Math.max(1,Math.floor(rect.width*dpr));
  canvas.height=Math.max(1,Math.floor(rect.height*dpr));
  render();
  renderAsc();
}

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

function layoutCallouts(items,w,h){
  if(!items.length)return [];
  var cx=0,cy=0;
  items.forEach(function(it){cx+=it.ax;cy+=it.ay;});
  cx/=items.length;cy/=items.length;
  var boxes=items.map(function(it,idx){
    var units=0;
    for(var i=0;i<it.text.length;i++)units+=it.text.charCodeAt(i)>127?1:0.58;
    var bw=Math.min(260,Math.max(56,Math.ceil(units*11)+16));
    var bh=24;
    var dx=it.ax-cx,dy=it.ay-cy,len=Math.hypot(dx,dy);
    if(len<1){var ang=(idx*2.39996);dx=Math.cos(ang);dy=Math.sin(ang);}else{dx/=len;dy/=len;}
    var bx=Math.max(8,Math.min(w-bw-266,it.ax+dx*28-bw/2));
    var by=Math.max(8,Math.min(h-bh-8,it.ay+dy*28-bh/2));
    return {ax:it.ax,ay:it.ay,x:bx,y:by,w:bw,h:bh,text:it.text,accent:it.accent||"gold"};
  });
  for(var it=0;it<32;it++){
    var moved=false;
    for(var i=0;i<boxes.length;i++){
      for(var j=i+1;j<boxes.length;j++){
        var a=boxes[i],b=boxes[j];
        var ox=(a.w+b.w)/2+6-Math.abs((b.x+b.w/2)-(a.x+a.w/2));
        var oy=(a.h+b.h)/2+6-Math.abs((b.y+b.h/2)-(a.y+a.h/2));
        if(ox>0&&oy>0){
          moved=true;
          if(ox<oy){var sx=(b.x>=a.x?1:-1)*(ox/2+0.5);a.x-=sx;b.x+=sx;}
          else{var sy=(b.y>=a.y?1:-1)*(oy/2+0.5);a.y-=sy;b.y+=sy;}
          a.x=Math.max(8,Math.min(w-a.w-266,a.x));a.y=Math.max(8,Math.min(h-a.h-8,a.y));
          b.x=Math.max(8,Math.min(w-b.w-266,b.x));b.y=Math.max(8,Math.min(h-b.h-8,b.y));
        }
      }
    }
    if(!moved)break;
  }
  return boxes;
}

function drawStar(c,x,y,r,color){
  c.save();c.beginPath();
  for(var i=0;i<10;i++){
    var ang=-Math.PI/2+i*Math.PI/5;
    var rad=i%2===0?r:r*0.46;
    var px=x+Math.cos(ang)*rad,py=y+Math.sin(ang)*rad;
    if(i===0)c.moveTo(px,py);else c.lineTo(px,py);
  }
  c.closePath();c.fillStyle=color;c.fill();c.lineWidth=1.5;c.strokeStyle="#090d14";c.stroke();c.restore();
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

  // 1. Batched base edges: EVERY ctx.arc is preceded by explicit ctx.moveTo(arc.sx, arc.sy)!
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

  // 2. Highlighted allocated / diff / weapon-set edges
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
    ctx.strokeStyle=color;ctx.lineWidth=lw;ctx.stroke();
  }
  var hiW=Math.max(24,2.4/cam.z);
  drawEdgeSubset(function(a,b){return allocSet.has(a)&&allocSet.has(b);},"#eab308",hiW);
  drawEdgeSubset(function(a,b){return keptSet.has(a)&&keptSet.has(b);},"#ca8a04",hiW);
  drawEdgeSubset(function(a,b){return ws1.has(a)&&ws1.has(b);},"#ef4444",hiW*1.15);
  drawEdgeSubset(function(a,b){return ws2.has(a)&&ws2.has(b);},"#22c55e",hiW*1.15);
  drawEdgeSubset(function(a,b){return ws3.has(a)&&ws3.has(b);},"#818cf8",hiW*1.15);
  drawEdgeSubset(function(a,b){return addSet.has(a)||addSet.has(b)?(addSet.has(a)||allocSet.has(a)||keptSet.has(a))&&(addSet.has(b)||allocSet.has(b)||keptSet.has(b)):false;},"#22c55e",hiW*1.25);
  drawEdgeSubset(function(a,b){return remSet.has(a)||remSet.has(b)?(remSet.has(a)||keptSet.has(a))&&(remSet.has(b)||keptSet.has(b)):false;},"#ef4444",hiW*1.15);

  // 3. Explicit paths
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
    ctx.strokeStyle=p.color||"#fb923c";ctx.lineWidth=hiW*1.4;ctx.stroke();
    ctx.restore();
  });

  // 4. 5 Jewel Overlays + overlap hotspots
  (v.jewels||[]).forEach(function(j){
    ctx.save();
    if(j.kind==="controlled_metamorphosis"){
      ctx.beginPath();
      ctx.moveTo(j.cx+j.outR,j.cy);ctx.arc(j.cx,j.cy,j.outR,0,Math.PI*2,false);
      if(j.inR>0){ctx.moveTo(j.cx+j.inR,j.cy);ctx.arc(j.cx,j.cy,j.inR,0,Math.PI*2,true);}
      ctx.fillStyle="rgba(245,158,11,0.14)";ctx.fill("evenodd");
      ctx.beginPath();ctx.moveTo(j.cx+j.outR,j.cy);ctx.arc(j.cx,j.cy,j.outR,0,Math.PI*2,false);
      ctx.strokeStyle=j.color||"#f59e0b";ctx.lineWidth=Math.max(22,2/cam.z);ctx.stroke();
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
    }else if(j.kind==="time_lost"||j.kind==="against_the_darkness"||j.kind==="from_nothing"||j.kind==="undying_hate"){
      ctx.beginPath();ctx.moveTo(j.cx+j.r,j.cy);ctx.arc(j.cx,j.cy,j.r,0,Math.PI*2,false);
      ctx.fillStyle=j.kind==="undying_hate"?"rgba(239,68,68,0.12)":j.kind==="from_nothing"?"rgba(236,72,153,0.14)":"rgba(56,189,248,0.12)";
      ctx.fill();
      ctx.strokeStyle=j.color||"#38bdf8";
      ctx.lineWidth=Math.max(22,2/cam.z);
      if(j.kind==="undying_hate")ctx.setLineDash([90,55]);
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

  // 5. Nodes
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

  // 6. Isolated stars (Anoints / Megalomaniac)
  var starIds=new Set(anointSet);
  (v.jewels||[]).forEach(function(j){if((j.kind==="anoint"||j.kind==="megalomaniac")&&j.targets)j.targets.forEach(function(id){starIds.add(id);});});
  starIds.forEach(function(id){var n=byId.get(id);if(n)drawStar(ctx,n.x,n.y,110,"#facc15");});

  ctx.restore();

  // 7. Screen-space 2D non-overlapping callout bubbles & R-01 warning badges
  var calloutInputs=[];
  (v.callouts||[]).forEach(function(c){
    var n=byId.get(c.id);
    if(!n)return;
    var p=worldToScreen(n.x,n.y);
    if(p.x<-40||p.x>w+40||p.y<-40||p.y>h+40)return;
    calloutInputs.push({ax:p.x,ay:p.y,text:c.text,accent:c.accent});
  });
  (v.jewels||[]).forEach(function(j){
    if(j.kind==="undying_hate"){
      var p=worldToScreen(j.cx,j.cy);
      calloutInputs.push({ax:p.x,ay:p.y,text:"[R-01] "+j.label,accent:"red"});
    }
  });
  var boxes=layoutCallouts(calloutInputs,w,h);
  var accentMap={gold:"#f59e0b",green:"#22c55e",red:"#ef4444",cyan:"#38bdf8",amber:"#fbbf24",purple:"#a855f7"};
  boxes.forEach(function(b){
    var col=accentMap[b.accent]||"#f59e0b";
    ctx.beginPath();ctx.moveTo(b.ax,b.ay);ctx.lineTo(b.x+b.w/2,b.y+b.h/2);
    ctx.strokeStyle=col;ctx.lineWidth=1.2;ctx.stroke();
    ctx.fillStyle="rgba(15,23,42,0.94)";ctx.strokeStyle=col;ctx.lineWidth=1.2;
    ctx.fillRect(b.x,b.y,b.w,b.h);ctx.strokeRect(b.x,b.y,b.w,b.h);
    ctx.fillStyle="#f8fafc";ctx.font="11px sans-serif";ctx.textBaseline="middle";
    ctx.fillText(b.text,b.x+7,b.y+b.h/2,b.w-14);
  });

  statusEl.textContent="PoE2 "+D.treeVersion+" | 缩放 "+(cam.z*100).toFixed(1)+"% | 节点 "+idxNodes.length;
}

function renderAsc(){
  var asc=D.ascIsland;
  if(!asc||!ascPanel.classList.contains("open"))return;
  var rect=ascCanvas.getBoundingClientRect();
  ascCanvas.width=Math.max(1,Math.floor(rect.width*dpr));
  ascCanvas.height=Math.max(1,Math.floor(rect.height*dpr));
  var c=ascCanvas.getContext("2d");
  var w=ascCanvas.width/dpr,h=ascCanvas.height/dpr;
  c.setTransform(dpr,0,0,dpr,0,0);
  c.clearRect(0,0,w,h);
  var b=asc.bounds;
  var bw=Math.max(400,b.maxX-b.minX+400),bh=Math.max(400,b.maxY-b.minY+400);
  var sc=Math.min(w/bw,h/bh)*0.86;
  var cx=(b.minX+b.maxX)/2,cy=(b.minY+b.maxY)/2;
  c.save();c.translate(w/2,h/2);c.scale(sc,sc);c.translate(-cx,-cy);
  var allocSet=new Set(curView().alloc||[]);
  c.beginPath();
  asc.edges.forEach(function(e){
    var a=asc.nodes[e[0]],bn=asc.nodes[e[1]];
    if(!a||!bn)return;
    c.moveTo(a[1],a[2]);c.lineTo(bn[1],bn[2]);
  });
  c.strokeStyle="rgba(148,163,184,0.45)";c.lineWidth=Math.max(18,1.5/sc);c.stroke();
  asc.nodes.forEach(function(n){
    var r=n[3]===3?68:44;
    c.beginPath();c.moveTo(n[1]+r,n[2]);c.arc(n[1],n[2],r,0,Math.PI*2,false);
    c.fillStyle=allocSet.has(n[0])?"#f59e0b":"#334155";c.fill();
    c.strokeStyle=n[7]&4?"#38bdf8":"#94a3b8";c.lineWidth=Math.max(14,1.2/sc);c.stroke();
  });
  c.restore();
}

function buildLegend(){
  legendEl.replaceChildren();
  var v=curView();
  var h=document.createElement("div");h.className="leg-h";h.textContent=v.label||D.title;legendEl.appendChild(h);
  var rows=[["#eab308","已点天赋 ("+(v.alloc?v.alloc.length:0)+")"]];
  if(v.diff){
    rows.push(["#22c55e","新增 +"+v.diff.added.length]);
    rows.push(["#ef4444","移除 -"+v.diff.removed.length]);
  }
  if(v.ws&&(v.ws.ws1.length||v.ws.ws2.length||v.ws.ws3.length)){
    if(v.ws.ws1.length)rows.push(["#ef4444","武器组 WS1 ("+v.ws.ws1.length+")"]);
    if(v.ws.ws2.length)rows.push(["#22c55e","武器组 WS2 ("+v.ws.ws2.length+")"]);
    if(v.ws.ws3.length)rows.push(["#818cf8","武器组 WS3 ("+v.ws.ws3.length+")"]);
  }
  (v.jewels||[]).forEach(function(j){rows.push([j.color||"#f59e0b",j.label+(j.hits?" ("+j.hits.length+")":"")]);});
  rows.forEach(function(pair){
    var r=document.createElement("div");r.className="leg-row";
    var d=document.createElement("span");d.className="dot";d.style.background=pair[0];
    var t=document.createElement("span");t.textContent=pair[1];
    r.appendChild(d);r.appendChild(t);legendEl.appendChild(r);
  });
  (v.jewels||[]).forEach(function(j){
    if(j.kind==="undying_hate"&&j.r01){
      var box=document.createElement("div");box.className="leg-note";box.textContent=j.r01;legendEl.appendChild(box);
    }
  });
  if(D.anchors&&D.anchors.length){
    var list=document.createElement("div");list.className="leg-list";
    D.anchors.slice(0,12).forEach(function(a){
      var it=document.createElement("div");it.className="leg-item";it.textContent=a.summary;
      it.addEventListener("click",function(){
        var nd=byId.get(a.id);
        if(nd){cam.x=nd.x;cam.y=nd.y;cam.z=Math.max(cam.z,0.16);render();}
      });
      list.appendChild(it);
    });
    legendEl.appendChild(list);
  }
}

function buildTabs(){
  tabsEl.replaceChildren();
  if(views.length<=1)return;
  views.forEach(function(v,idx){
    var btn=document.createElement("button");
    btn.type="button";
    btn.className="tab-btn"+(idx===activeIdx?" active":"");
    btn.textContent=v.label;
    btn.addEventListener("click",function(){
      activeIdx=idx;
      fitBounds(computeViewFocusBounds(curView()));
      buildTabs();buildLegend();render();renderAsc();
    });
    tabsEl.appendChild(btn);
  });
}

function showTooltip(n,cx,cy){
  if(!n){tooltip.style.display="none";return;}
  tooltip.replaceChildren();
  var nm=document.createElement("div");nm.className="tt-name";nm.textContent=(n.zh||n.en||("#"+n.id));tooltip.appendChild(nm);
  if(n.zh&&n.en&&n.zh!==n.en){
    var en=document.createElement("div");en.className="tt-en";en.textContent=n.en+" (#"+n.id+")";tooltip.appendChild(en);
  }else{
    var idEl=document.createElement("div");idEl.className="tt-en";idEl.textContent="#"+n.id;tooltip.appendChild(idEl);
  }
  var anc=D.anchorById&&D.anchorById[String(n.id)];
  if(anc){
    var m=document.createElement("div");m.className="tt-meta";m.textContent=anc;tooltip.appendChild(m);
  }
  if(n.st&&n.st.length){
    var stBox=document.createElement("div");stBox.className="tt-stats";
    n.st.forEach(function(si){
      var line=document.createElement("div");line.className="tt-stat";line.textContent=S[si]||"";stBox.appendChild(line);
    });
    tooltip.appendChild(stBox);
  }
  tooltip.style.display="block";
  var r=canvas.getBoundingClientRect();
  var left=Math.min(r.width-310,Math.max(10,cx+14));
  var top=Math.min(r.height-tooltip.offsetHeight-10,Math.max(10,cy+14));
  tooltip.style.left=left+"px";tooltip.style.top=top+"px";
}

canvas.addEventListener("wheel",function(ev){
  ev.preventDefault();
  var rect=canvas.getBoundingClientRect();
  var sx=ev.clientX-rect.left,sy=ev.clientY-rect.top;
  var before=screenToWorld(sx,sy);
  var factor=ev.deltaY<0?1.18:1/1.18;
  cam.z=Math.max(0.015,Math.min(0.8,cam.z*factor));
  var after=screenToWorld(sx,sy);
  cam.x+=before.x-after.x;cam.y+=before.y-after.y;
  render();
},{passive:false});

canvas.addEventListener("mousedown",function(ev){
  dragging=true;dragX=ev.clientX;dragY=ev.clientY;canvas.classList.add("dragging");
});
window.addEventListener("mouseup",function(){dragging=false;canvas.classList.remove("dragging");});
window.addEventListener("mousemove",function(ev){
  var rect=canvas.getBoundingClientRect();
  var sx=ev.clientX-rect.left,sy=ev.clientY-rect.top;
  if(dragging){
    cam.x-=(ev.clientX-dragX)/cam.z;cam.y-=(ev.clientY-dragY)/cam.z;
    dragX=ev.clientX;dragY=ev.clientY;render();return;
  }
  if(sx<0||sy<0||sx>rect.width||sy>rect.height){showTooltip(null,0,0);return;}
  var pt=screenToWorld(sx,sy);
  var best=null,bestD2=(120/Math.max(0.04,cam.z));
  bestD2=Math.min(260,Math.max(90,bestD2));bestD2*=bestD2;
  for(var i=0;i<idxNodes.length;i++){
    var n=idxNodes[i],dx=n.x-pt.x,dy=n.y-pt.y,d2=dx*dx+dy*dy;
    if(d2<bestD2){bestD2=d2;best=n;}
  }
  hoverNode=best;
  showTooltip(best,sx,sy);
});

searchEl.addEventListener("input",function(){
  var q=(searchEl.value||"").trim().toLowerCase();
  searchHits.clear();
  if(!q){searchCountEl.textContent="";render();return;}
  var first=null;
  for(var i=0;i<idxNodes.length;i++){
    var n=idxNodes[i];
    if(String(n.id)===q||n.en.toLowerCase().indexOf(q)>=0||n.zh.toLowerCase().indexOf(q)>=0){
      searchHits.add(n.id);
      if(!first)first=n;
    }
  }
  searchCountEl.textContent=searchHits.size+" 命中";
  if(first){cam.x=first.x;cam.y=first.y;cam.z=Math.max(cam.z,0.14);}
  render();
});

document.getElementById("btn-fit").addEventListener("click",function(){fitBounds(computeViewFocusBounds(curView()));render();});
document.getElementById("btn-full").addEventListener("click",function(){fitBounds(D.mainBounds);render();});
document.getElementById("btn-png").addEventListener("click",function(){
  var link=document.createElement("a");
  link.download="poe2-tree-viz.png";
  link.href=canvas.toDataURL("image/png");
  link.click();
});
if(D.ascIsland&&ascToggleBtn){
  ascToggleBtn.style.display="inline-block";
  ascHeadTitle.textContent="升华岛 · "+(D.ascIsland.zh||D.ascIsland.name);
  ascToggleBtn.addEventListener("click",function(){
    ascPanel.classList.toggle("open");
    renderAsc();
  });
}

window.addEventListener("resize",resize);
buildTabs();buildLegend();
resize();
fitBounds(computeViewFocusBounds(curView()));
render();
})();`;
