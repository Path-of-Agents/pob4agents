// SPDX-License-Identifier: GPL-3.0-only

/**
 * Browser UI controls, callout repulsion, ascendancy panel, tooltip & event wiring
 * for Tier 1 zero-network interactive HTML. Concatenated inside the IIFE started by `html_client.ts`.
 * Invariants: zero `innerHTML`, strict `safeCol` hex guard, explicit `moveTo` before every `arc`.
 */
export const TREE_VIZ_HTML_CLIENT_UI = `function layoutCallouts(items,w,h){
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

function renderCalloutsOverlay(v,w,h){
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
      if(j.r01){
        var p=worldToScreen(j.cx,j.cy);
        calloutInputs.push({ax:p.x,ay:p.y,text:"[R-01] "+j.label,accent:"red"});
      }else if(j.conquered&&j.conquered.length){
        j.conquered.slice(0,6).forEach(function(c){
          var nd=byId.get(c.id);
          if(!nd)return;
          var p=worldToScreen(nd.x,nd.y);
          if(p.x<-40||p.x>w+40||p.y<-40||p.y>h+40)return;
          var b=c.desecrated?"[亵渎] ":"[征服] ";
          calloutInputs.push({ax:p.x,ay:p.y,text:b+c.name+(c.orig?" <- "+c.orig:""),accent:c.desecrated?"purple":"cyan"});
        });
      }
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

function resize(){
  var rect=canvas.getBoundingClientRect();
  canvas.width=Math.max(1,Math.floor(rect.width*dpr));
  canvas.height=Math.max(1,Math.floor(rect.height*dpr));
  render();
  renderAsc();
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
  (v.jewels||[]).forEach(function(j){rows.push([safeCol(j.color,"#f59e0b"),j.label+(j.hits?" ("+j.hits.length+")":"")]);});
  rows.forEach(function(pair){
    var r=document.createElement("div");r.className="leg-row";
    var d=document.createElement("span");d.className="dot";d.style.background=safeCol(pair[0],"#f59e0b");
    var t=document.createElement("span");t.textContent=pair[1];
    r.appendChild(d);r.appendChild(t);legendEl.appendChild(r);
  });
  (v.jewels||[]).forEach(function(j){
    if(j.kind==="undying_hate"&&j.r01){
      var box=document.createElement("div");box.className="leg-note";box.textContent=j.r01;legendEl.appendChild(box);
    }
    if(j.kind==="undying_hate"&&j.conquered&&j.conquered.length){
      j.conquered.slice(0,8).forEach(function(c){
        var r=document.createElement("div");r.className="leg-row";
        var d=document.createElement("span");d.className="dot";d.style.background=c.desecrated?"#c084fc":"#38bdf8";
        var t=document.createElement("span");
        t.textContent=(c.desecrated?"[亵渎] ":"[征服] ")+c.name+(c.orig?" <- "+c.orig:"");
        r.appendChild(d);r.appendChild(t);legendEl.appendChild(r);
      });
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
  var cj=null;
  (curView().jewels||[]).forEach(function(j){
    if(j.conquered){j.conquered.forEach(function(c){if(c.id===n.id)cj=c;});}
  });
  if(cj){
    var cm=document.createElement("div");cm.className="tt-meta";
    cm.textContent=(cj.desecrated?"[亵渎覆写] ":"[征服大点] ")+cj.name+(cj.orig?" (原: "+cj.orig+")":"");
    tooltip.appendChild(cm);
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
