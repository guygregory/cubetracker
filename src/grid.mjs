import {cameraPoint,corners,sides} from './geometry.mjs'
import {hsv,white} from './colors.mjs'

// All grid checks use the same projected square and the original pixels.
export const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1])
export const area = q => ((q[2][0]-q[0][0])*(q[3][1]-q[1][1])-(q[2][1]-q[0][1])*(q[3][0]-q[1][0]))/2

// Perspective mapping of a 3 by 3 grid to its four measured outer corners.
export function squareMap(q) {
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = q
  const a=x1-x2, b=x3-x2, c=y1-y2, d=y3-y2
  const sx=x0-x1+x2-x3, sy=y0-y1+y2-y3
  const g=(sx*d-sy*b)/(a*d-b*c), h=(a*sy-c*sx)/(a*d-b*c)
  return (u,v) => {
    const w = 3+g*u+h*v
    return [(3*x0+((1+g)*x1-x0)*u+((1+h)*x3-x0)*v)/w,
            (3*y0+((1+g)*y1-y0)*u+((1+h)*y3-y0)*v)/w]
  }
}

export function acceptable(q,{width,height},tracking=false) {
  const a = area(q)
  // An established pose supplies the grid spacing when the cube recedes.
  // A distant background pattern still needs a larger area to start a scan.
  if (!(a > (tracking ? .013 : .025)*height*height &&
        a < (tracking ? 1.85 : 1.13)*height*height)) return false
  const lengths = q.map((p,i) => dist(p,q[(i+1)%4]))
  if (Math.min(...lengths)<(tracking ? .075 : .10)*height || Math.max(...lengths)>(tracking ? 1.6 : 1.16)*height ||
      a<.21*Math.max(...lengths)**2) return false
  const margin = height*(tracking ? .55 : .06)
  for (let i=0;i<4;i++) {
    const [x,y] = q[i]
    if (!(x>=-margin && y>=-margin && x<=width+margin && y<=height+margin)) return false
    if (lengths[i]<.51*lengths[(i+2)%4]) return false
  }
  return true
}

export function junctions(image,q) {
  const point = squareMap(q), {data,width,height} = image
  const value = (u,v) => {
    const [x,y] = point(u,v)
    if (x<0 || y<0 || x>width-1 || y>height-1) return -1
    const i = (Math.round(y)*width+Math.round(x))*4
    return Math.max(data[i],data[i+1],data[i+2])
  }
  let gaps = 0
  for (const u of [1,2]) for (const v of [1,2]) {
    if (value(u,v)<0) continue
    const light = Math.max(value(u-.36,v),value(u+.36,v),value(u-.36,v-.36),value(u+.36,v+.36))
    let dark = 0
    for (let i=-4;i<=4;i++) for (let j=-4;j<=4;j++) {
      const pixel = value(u+i*.04,v+j*.04)
      if (pixel>=0 && pixel<.82*light) dark++
    }
    if (dark>=3) gaps++
  }
  return gaps
}

// A single band can have dark seams along its length, but it has no
// three-way split across its width. Look for contrast across BOTH sets of
// dividers. On a stickerless face it may exist only at the four recesses.
export function divided({width,height,data},q,clipped=false,checkBands=false) {
  const point = squareMap(q)
  const sample = (u,v) => {
    const [x,y] = point(u,v)
    if (x<0 || y<0 || x>width-1 || y>height-1) return -1
    return (Math.round(y)*width+Math.round(x))*4
  }
  function split(vertical,line,t) {
    const at = u=>vertical ? sample(u,t) : sample(t,u)
    let left = at(line-.28), right = at(line+.28)
    // A seam near the frame edge can still have sticker pixels on
    // both sides even when the usual comparison patch falls outside.
    if (clipped && left<0) left = at(line-.15)
    if (clipped && right<0) right = at(line+.15)
    if (left<0 || right<0) return false
    let contrast = 0
    for (let k=0;k<3;k++) contrast = Math.max(contrast,Math.abs(data[left+k]-data[right+k]))
    if (contrast>=30) return true
    for (let s=-3;s<=3;s++) {
      const i=at(line+s*.05)
      if (i<0) continue
      for (let k=0;k<3;k++) if (Math.min(data[left+k],data[right+k])-data[i+k]>=16) return true
    }
    return false
  }
  // Two columns have a real seam at one half, exactly where a 3x3
  // should have tile interiors. Follow that valley across both outer
  // rows, away from rounded corners and any logo on the center tile.
  function middleSeam(vertical,t) {
    const value = u=>{
      const i = vertical ? sample(u,t) : sample(t,u)
      return i<0 ? 0 : Math.max(data[i],data[i+1],data[i+2])
    }
    const light = Math.min(value(1.18),value(1.82))
    for (let i=-5;i<=5;i++) {
      if (light-value(1.5+i*.04)>Math.max(16,light*.22)) return true
    }
    return false
  }
  // Two rows of a returning cube plus the background can appear to be a
  // full face. On a weak outline, verify the outer bands independently.
  if (checkBands) for (const vertical of [true,false]) for (const band of [0,2]) {
    let hits = 0
    for (const t of [.28,.50,.72]) {
      if (split(vertical,1,band+t) || split(vertical,2,band+t)) hits++
    }
    if (hits<2) return false
  }
  let lines = 0
  for (const vertical of [true,false]) for (const line of [1,2]) {
    let hits = 0
    for (const t of [.5,1.5,2.5]) if (split(vertical,line,t)) hits++
    // Several samples of one recess count as just one intersection.
    if (hits<2) for (const t of [1,2]) {
      if ([0,-.06,.06].some(d=>split(vertical,line,t+d))) hits++
    }
    if (hits>=2) lines++
    else if (!clipped || [.5,1.5,2.5].filter(t=>vertical ?
      sample(line-.28,t)>=0 && sample(line+.28,t)>=0 :
      sample(t,line-.28)>=0 && sample(t,line+.28)>=0).length>=2) return false
  }
  if (lines<3) return false
  for (const vertical of [true,false]) {
    if ([.4,.6,2.4,2.6].every(t=>middleSeam(vertical,t))) return false
  }
  return true
}

// Count tile centers with an actual boundary across the requested edge.
// A cropped edge gives no evidence either way.
export function boundary({width,height,data},quad,edge) {
  const point = squareMap(quad.map((_,i)=>quad[(i+edge)%4]))
  const index = (u,v) => {
    const [x,y] = point(u,v).map(Math.round)
    if (x<0 || x>=width || y<0 || y>=height) return -1
    return (y*width+x)*4
  }
  let hits = 0, seen = 0
  for (const u of [.5,1.5,2.5]) {
    const inner=index(u,.28), outer=index(u,-.22)
    if (inner<0 || outer<0) continue
    seen++
    if ([0,1,2].some(k=>Math.abs(data[inner+k]-data[outer+k])>36)) hits++
  }
  if (seen>=2) return hits
}

// A grid shifted by a whole row can still have excellent internal
// intersections. Check the outline of the entire projected cube as well.
// Shared edges of two front-facing squares cancel out of the silhouette.
const edges = sides.flatMap(side=>corners[side].map((a,i)=>{
  const b=corners[side][(i+1)%4]
  const other=sides.find(f=>f!==side && [a,b].every(p=>
    corners[f].some(q=>p.every((v,k)=>v===q[k]))))
  return {side,other,i}
}))

export function silhouette({data,width,height},lens) {
  const visible={}
  for (const side of sides) {
    const q=corners[side].map(p=>cameraPoint(lens,p))
    if (area(q)>0) visible[side]=q
  }
  const [cx,cy]=cameraPoint(lens,[0,0,0])
  const size=lens.focal/lens.origin[2]
  const pixel=(x,y)=>x<0 || y<0 || x>width-1 || y>height-1 ? -1 :
    (Math.round(y)*width+Math.round(x))*4
  const painted=k=>{
    const r=data[k], g=data[k+1], b=data[k+2]
    const v=Math.max(r,g,b), d=v-Math.min(r,g,b)
    if (v<59) return false
    const h=!d ? 0 : v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d
    return (v>174 && white(60*h,d/v,v)) || d>v*(h<.7 ? (v<155 ? .80 : .72) : .46)
  }
  let inside=0, outside=0, contrast=0, seen=0, pairs=0
  let weakest=1, vivid=0
  for (const {side,other,i} of edges) {
    if (!visible[side] || visible[other]) continue
    const a=visible[side][i], b=visible[side][(i+1)%4]
    const count=Math.ceil(10*dist(a,b)/size)
    let length=0, colored=0, hits=0
    for (let j=0;j<count;j++) {
      const t=(j+.5)/count
      const x=a[0]+t*(b[0]-a[0]), y=a[1]+t*(b[1]-a[1])
      const start=pixel(x-.14*(x-cx),y-.14*(y-cy))
      if (start<0) continue
      if (painted(start)) inside++
      seen++
      const end=pixel(x+.16*(x-cx),y+.16*(y-cy))
      if (end<0) continue
      if (painted(end)) outside++
      const v=Math.max(data[end],data[end+1],data[end+2])
      if (v>75 && Math.min(data[end],data[end+1],data[end+2])<.35*v) colored++
      const k=pixel(x,y)
      if ([0,1,2].some(i=>Math.abs(data[start+i]-data[end+i])>38)) {
        contrast++
        hits++
      } else if (k>=0 && [0,1,2].some(i=>Math.abs(data[k+i]-data[start+i])>32)) hits++
      pairs++
      length++
    }
    if (length>=5) {
      weakest=Math.min(weakest,hits/length)
      vivid=Math.max(vivid,colored/length)
    }
  }
  // Matching the other three edges cannot make up for a missing edge
  // or an entire band of brightly colored stickers beyond the outline.
  return inside/Math.max(1,seen)+.5*(contrast-outside)/Math.max(1,pairs)-
    .34*Math.max(0,.38-weakest)-.34*Math.max(0,vivid-.6)
}

export function read(image,{side,quad}) {
  const {width,height,data} = image
  const point = squareMap(quad)
  const uncertain = []
  const clipped = []
  const margin = Math.max(3,Math.sqrt(area(quad))*.02)
  const channels = [new Uint8Array(169),new Uint8Array(169),new Uint8Array(169)]
  // A glossy blue sticker can turn almost white under a window or lamp.
  // Its rounded rim reflects the light in different directions. Require
  // saturated pixels on separate edges so a blue neighbor cannot vote
  // for a white sticker. Use actual rim pixels or flag a mixed reading.
  function coolRim(i) {
    const blues=[]
    let edges=0
    for (let side=0;side<4;side++) {
      const start=blues.length
      for (const t of [-.24,-.12,0,.12,.24]) for (const r of [.41,.455]) {
        const d=side<2 ? r : -r
        const [x,y]=point(i%3+.5+(side%2 ? t : d),Math.floor(i/3)+.5+(side%2 ? d : t))
        if (x<0 || y<0 || x>width-1 || y>height-1) continue
        const k=(Math.round(y)*width+Math.round(x))*4
        const rgb=[data[k],data[k+1],data[k+2]]
        const [h,s,v]=hsv(rgb)
        if (h>=190 && h<=235 && v>=60 && s>.5) blues.push(rgb)
      }
      if (blues.length-start>=2) edges++
    }
    if (edges>=2 && blues.length>=7) {
      return [0,1,2].map(k=>blues.map(rgb=>rgb[k]).sort((a,b)=>a-b)[blues.length>>1])
    }
    if (edges>=2 && blues.length>=4) return null
  }
  // A reflection can fill the entire sampling patch with white while
  // leaving the sticker's own color visible near its edges.
  function coloredRim(i) {
    let colored = 0
    for (const a of [-.31,0,.31]) for (const b of [-.31,0,.31]) {
      if (!a && !b) continue
      const [x,y] = point(i%3+.5+a,Math.floor(i/3)+.5+b)
      if (x<0 || y<0 || x>width-1 || y>height-1) continue
      const k = (Math.round(y)*width+Math.round(x))*4
      const r=data[k], g=data[k+1], b2=data[k+2]
      if (Math.max(r,g,b2)-Math.min(r,g,b2)>95) colored++
    }
    return colored>=3
  }
  const samples = Array.from({length:9},(_,i) => {
    const [cx,cy] = point(i%3+.5,Math.floor(i/3)+.5)
    if (cx<margin || cy<margin || cx>width-1-margin || cy>height-1-margin) {
      clipped.push(i)
      uncertain.push(i)
      return [0,0,0]
    }
    let n = 0
    // Avoid a center logo, the rounded corners, and neighboring faces.
    const step = i===4 ? .04 : .029
    const radius = i===4 ? 8 : 6
    for (let dy=-radius;dy<=radius;dy++) for (let dx=-radius;dx<=radius;dx++) {
      if (i===4 && (Math.max(Math.abs(dx),Math.abs(dy))<7 ||
                    Math.min(Math.abs(dx),Math.abs(dy))>4)) continue
      const [x,y] = point(i%3+.5+dx*step,Math.floor(i/3)+.5+dy*step)
      if (!(x>=0 && y>=0 && x<=width-1 && y<=height-1)) continue
      const offset = (Math.round(y)*width+Math.round(x))*4
      for (let k=0;k<3;k++) channels[k][n]=data[offset+k]
      n++
    }
    const median = channels.map(a=>a.subarray(0,n).sort()[n>>1] ?? 0)
    const tail=Math.floor(n*(i===4 ? .20 : .10))
    const [h,s,v] = hsv(median)
    // A muted warm patch (often a finger or background) is poor evidence
    // for a saturated red/orange tile, even if the entire patch is covered.
    const muted = (h<47 || h>335) && !white(h,s,v) && s<.71
    const cool = h>=190 && h<=235
    const blue = v>=120 && white(h,s,v) && ((cool && s>.07) ||
      (v>=218 && s<.07)) ? coolRim(i) : undefined
    const shadow = ((h<26 || h>335) && s>.14 && s<.28 && v<195) || (v<86 && s<.66)
    // With very little light a yellow edge can match orange, or white
    // can look blue. Withhold borderline samples until the face turns.
    const dimWarm = v<140 && ((h>3 && h<8) || (h>20 && h<36))
    const dimCool = cool && !blue && ((v<126 && s<.50) || (v<165 && s>.36 && s<.46))
    if (n<40 || v<55 || muted || shadow || dimWarm || dimCool || blue===null ||
        (white(h,s,v) && v<120) ||
        (v>=248 && s<.10 && coloredRim(i)) ||
        channels.some(a=>a[n-1-tail]-a[tail]>76)) uncertain.push(i)
    return blue || median
  })
  return {side,samples,uncertain,clipped}
}

// Missing centers never provide a color. A clipped grid still needs at
// least three dividers and two independently visible intersections.
export function trackedView(image,view) {
  const {quad} = view
  if (!acceptable(quad,image,true)) return
  const clipped = quad.some(([x,y])=>x<0 || y<0 || x>=image.width || y>=image.height)
  if (!divided(image,quad,clipped) || junctions(image,quad)<2) return
  const cells = read(image,view)
  if (cells.uncertain.length<=4 || (clipped && cells.uncertain.length<=6) ||
      (cells.clipped.length===7 && cells.uncertain.length===7 && cells.clipped.includes(4))) return cells
}

// A predicted square needs independent pixel evidence. In particular, a
// single narrow band cannot explain a whole cube unless the larger side
// its tilt implies also has a real 3x3 pattern in the expected place.
export function supportedView(image,view,paired=false) {
  const {quad} = view
  if (!acceptable(quad,image) || junctions(image,quad)<(paired ? 2 : 3) ||
      !divided(image,quad)) return
  const extra = read(image,view)
  if (extra.uncertain.length<=(paired ? 3 : 2)) return extra
}
