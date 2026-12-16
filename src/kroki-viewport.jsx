import React, { useLayoutEffect, useRef, useState } from 'react';
import { mapBounds, fitView, constrainView, zoomAround, midpoint, distance } from './kroki-viewport.js';

// Only the live map consumes this component. The layout editor is untouched.
export function KrokiViewport({ elements, children, showZoomControls = false }) {
  const bounds=mapBounds(elements);
  const geometryKey=JSON.stringify(bounds);
  const host=useRef(null), pointers=useRef(new Map()), dragged=useRef(false), suppressClick=useRef(false);
  const sizeRef=useRef({width:1,height:1}), viewRef=useRef(fitView(bounds,{width:1,height:1}));
  const [view,setView]=useState(viewRef.current);
  const update=next=>{viewRef.current=next;setView(next);};
  useLayoutEffect(()=>{
    const node=host.current;
    if(!node)return;
    let first=true;
    const resize=()=>{
      const size={width:node.clientWidth,height:node.clientHeight};
      if(!size.width||!size.height)return;
      const old=sizeRef.current;
      const wasFit=first||viewRef.current.scale<=fitView(bounds,old).scale+0.0001;
      sizeRef.current=size;first=false;
      update(wasFit?fitView(bounds,size):constrainView(viewRef.current,bounds,size));
    };
    resize();
    const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(resize):null;
    observer?.observe(node);
    window.addEventListener('resize',resize);
    return ()=>{observer?.disconnect();window.removeEventListener('resize',resize);};
  },[geometryKey]);
  const reset=()=>update(fitView(bounds,sizeRef.current));
  const zoom=multiplier=>{
    const s=sizeRef.current,c={x:s.width/2,y:s.height/2};
    update(zoomAround(viewRef.current,c,c,viewRef.current.scale*multiplier,bounds,s));
  };
  const point=e=>{const r=host.current.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
  function down(e){
    if(e.button!==0&&e.pointerType==='mouse')return;
    if(!pointers.current.size){dragged.current=false;suppressClick.current=false;}
    const p=point(e);
    pointers.current.set(e.pointerId,{...p,start:p});
    // Capture on the original target, preserving ordinary desk taps.
    try{e.target.setPointerCapture(e.pointerId);}catch{}
    if(pointers.current.size>1){dragged.current=true;suppressClick.current=true;}
  }
  function move(e){
    const old=pointers.current.get(e.pointerId);
    if(!old)return;
    const next=point(e), before=[...pointers.current.values()];
    pointers.current.set(e.pointerId,{...next,start:old.start});
    const after=[...pointers.current.values()], current=viewRef.current;
    if(after.length>=2){
      dragged.current=true;suppressClick.current=true;
      const a=midpoint(before[0],before[1]), b=midpoint(after[0],after[1]);
      const ratio=distance(after[0],after[1])/Math.max(1,distance(before[0],before[1]));
      update(zoomAround(current,a,b,current.scale*ratio,bounds,sizeRef.current));
    }else if(dragged.current||distance(next,old.start)>6){
      dragged.current=true;suppressClick.current=true;
      update(constrainView({...current,x:current.x+next.x-old.x,y:current.y+next.y-old.y},bounds,sizeRef.current));
    }
  }
  function end(e){
    if(!pointers.current.has(e.pointerId))return;
    if(e.type==='pointercancel'){dragged.current=true;suppressClick.current=true;}
    pointers.current.delete(e.pointerId);
    if(dragged.current)suppressClick.current=true;
  }
  function click(e){
    // Keyboard activation remains available even after a pointer gesture.
    if(suppressClick.current&&(e.detail!==0||Boolean(e.nativeEvent?.pointerType))){e.stopPropagation();e.preventDefault();}
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-slate-600">İki parmakla yakınlaştırın, sürükleyerek gezinin.</p>
      <div className="flex items-center gap-1">
        {showZoomControls === true && <>
        <button type="button" aria-label="Uzaklaştır" onClick={()=>zoom(1/1.3)} className="w-10 h-10 bg-white border rounded-lg font-black text-xl">−</button>
        <span className="min-w-14 text-center text-xs font-bold text-slate-600" aria-live="polite">{Math.round(view.scale/fitView(bounds,sizeRef.current).scale*100)}%</span>
        <button type="button" aria-label="Yakınlaştır" onClick={()=>zoom(1.3)} className="w-10 h-10 bg-white border rounded-lg font-black text-xl">+</button>
        </>}
        <button type="button" onClick={reset} className="h-10 px-3 bg-blue-50 border border-blue-200 text-blue-800 rounded-lg text-xs font-bold">Tamamını Gör</button>
      </div>
    </div>
    <div ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onClickCapture={click}
      onKeyDown={e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const v=viewRef.current;update(constrainView({...v,x:v.x+(e.key==='ArrowLeft'?40:e.key==='ArrowRight'?-40:0),y:v.y+(e.key==='ArrowUp'?40:e.key==='ArrowDown'?-40:0)},bounds,sizeRef.current));}}
      tabIndex={0} aria-label="Canlı masa krokisi; yakınlaştırma ve yön tuşlarıyla gezilebilir"
      className="relative w-full overflow-hidden border-2 border-slate-300 rounded-2xl bg-slate-50 shadow-inner select-none cursor-grab"
      style={{aspectRatio:`${bounds.width} / ${bounds.height}`,minHeight:260,maxHeight:'min(65vh, 800px)',touchAction:'none',overscrollBehavior:'contain'}}>
      <div style={{position:'absolute',left:0,top:0,width:bounds.width,height:bounds.height,transformOrigin:'0 0',transform:`translate(${view.x}px,${view.y}px) scale(${view.scale})`,backgroundColor:'white',backgroundImage:'radial-gradient(#e2e8f0 1px,transparent 1px)',backgroundSize:'20px 20px'}}>
        <div style={{position:'absolute',left:-bounds.x,top:-bounds.y,width:900,height:1000}}>{children}</div>
      </div>
    </div>
  </div>;
}
