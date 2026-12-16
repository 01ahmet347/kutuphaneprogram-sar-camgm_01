// Read-only geometry for the live map; no desk coordinates are changed.
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export function mapBounds(elements) {
  const rects = elements.map(el => {
    const x = Number(el.x), y = Number(el.y), w = Number(el.w), h = Number(el.h);
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
    const margin = el.type === 'desk' ? 30 : 4;
    return { x:x-margin, y:y-margin, right:x+w+margin, bottom:y+h+margin };
  }).filter(Boolean);
  if (!rects.length) return {x:0,y:0,width:900,height:1000};
  const x = Math.min(...rects.map(r=>r.x))-8, y=Math.min(...rects.map(r=>r.y))-8;
  return {x,y,width:Math.max(...rects.map(r=>r.right))+8-x,height:Math.max(...rects.map(r=>r.bottom))+8-y};
}
export function fitScale(bounds, size) {
  return Math.min(1, Math.max(1,size.width)/bounds.width, Math.max(1,size.height)/bounds.height);
}
export function constrainView(view, bounds, size) {
  const scale = clamp(view.scale, fitScale(bounds,size), Math.max(2.5,fitScale(bounds,size)));
  const width=bounds.width*scale, height=bounds.height*scale;
  return { scale, x:width<=size.width?(size.width-width)/2:clamp(view.x,size.width-width,0),
    y:height<=size.height?(size.height-height)/2:clamp(view.y,size.height-height,0) };
}
export function fitView(bounds,size) {
  return constrainView({scale:fitScale(bounds,size),x:0,y:0},bounds,size);
}
export function zoomAround(view, from, to, scale, bounds, size) {
  const next=clamp(scale,fitScale(bounds,size),2.5), ratio=next/view.scale;
  return constrainView({scale:next,x:to.x-(from.x-view.x)*ratio,y:to.y-(from.y-view.y)*ratio},bounds,size);
}
export const midpoint = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
export const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
