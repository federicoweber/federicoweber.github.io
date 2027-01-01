// Nearby road geometry is drawn directly from the current opt-in Overpass
// response. Nothing is downloaded separately, persisted, or invented.
export function mapPoint(fix, point, scale, cx, cy) {
  const dlon = ((point.lon - fix.longitude + 540) % 360) - 180;
  return [cx + dlon * 111195 * Math.cos(fix.latitude * Math.PI / 180) * scale,
    cy - (point.lat - fix.latitude) * 111195 * scale];
}
export function mapRoads(elements) {
  const roads = [];
  for (const way of elements ?? []) {
    if (way.type !== "way" || !way.tags?.highway || !Array.isArray(way.geometry)) continue;
    const valid = way.geometry.filter(p => Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p?.lon) && Math.abs(p.lon) <= 180);
    // Do not connect broken geometry with imaginary roads.
    if (valid.length !== way.geometry.length || valid.length < 2) continue;
    const highway = way.tags.highway;
    const major = /^(motorway|trunk|primary|secondary)(?:_link)?$/.test(highway);
    roads.push({ geometry: valid, major });
  }
  return roads.sort((a,b) => Number(a.major) - Number(b.major));
}
export function drawMiniMap(canvas, fix, elements, theme = "light") {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width*ratio)) canvas.width = Math.round(width*ratio);
  if (canvas.height !== Math.round(height*ratio)) canvas.height = Math.round(height*ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,width,height);
  const cx=width/2, cy=height/2, scale=Math.max(.45, Math.min(1.1,width/650));
  const dark=theme==="dark", ink=dark?"#ece8e0":"#16150f", minor=dark?"#877f72":"#34312a";
  ctx.lineCap="round";ctx.lineJoin="round";
  for (const way of mapRoads(elements)) {
    ctx.beginPath();
    way.geometry.forEach((p,i)=>{
      const [x,y]=mapPoint(fix,p,scale,cx,cy);
      if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    });
    ctx.strokeStyle=way.major?ink:minor;
    ctx.globalAlpha=way.major?.64:.48;
    ctx.lineWidth=way.major?3.2:1.45;ctx.stroke();
    if(way.major){ctx.strokeStyle=dark?"#302e28":"#78736a";ctx.lineWidth=1.05;ctx.globalAlpha=.8;ctx.stroke();}
  }
  ctx.globalAlpha=1;
  // North-up streets; the position arrow points along GPS heading when known.
  ctx.save();ctx.translate(cx,cy);
  ctx.strokeStyle=ink;ctx.globalAlpha=.45;ctx.lineWidth=1;
  ctx.beginPath();ctx.arc(0,0,14,0,Math.PI*2);ctx.stroke();
  ctx.globalAlpha=1;ctx.fillStyle=ink;
  if(Number.isFinite(fix.heading) && Number.isFinite(fix.speed) && fix.speed>.65) {
    ctx.rotate(fix.heading*Math.PI/180);
    ctx.beginPath();ctx.moveTo(0,-10);ctx.lineTo(6,7);ctx.lineTo(0,3);ctx.lineTo(-6,7);ctx.closePath();ctx.fill();
  } else { ctx.beginPath();ctx.arc(0,0,4,0,Math.PI*2);ctx.fill(); }
  ctx.restore();
}
