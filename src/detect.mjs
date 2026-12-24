import {adjoining,fitPose} from './pose.mjs'
import {hsv,white,yellowLimit} from './colors.mjs'

// Work in camera pixels until a set of neighboring planes has been matched.
// Every quad winds clockwise in the image. Start at the most upright corner.
const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1])
const middle = q => [0,1].map(k => (q[0][k]+q[1][k]+q[2][k]+q[3][k])/4)
const area = q => ((q[2][0]-q[0][0])*(q[3][1]-q[1][1])-(q[2][1]-q[0][1])*(q[3][0]-q[1][0]))/2
const upright = q => {
  if (area(q)<0) q.reverse()
  const score = q.map(([x,y]) => x+y)
  const first = score.indexOf(Math.min(...score))
  return q.slice(first).concat(q.slice(0,first))
}

function contours(cv,mask,lo,hi,solid=false,outlines) {
  const all = new cv.MatVector(), hierarchy = new cv.Mat()
  const polygon = new cv.Mat(), hull = new cv.Mat()
  const result = []
  try {
    cv.findContours(mask,all,hierarchy,solid ? cv.RETR_EXTERNAL : cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE)
    for (let i=0;i<all.size();i++) {
      const c = all.get(i)
      try {
        const a = cv.contourArea(c)
        if (a < lo || a > hi) continue
        cv.convexHull(c,hull)
        if (cv.contourArea(hull) > a*(solid ? 1.3 : 1.15)) continue
        const perimeter = cv.arcLength(hull,true)
        // Preserve the small bend where two faces meet. At larger
        // angles, simplify rounded corners until six vertices remain.
        if (outlines && a>lo*5) {
          for (const tolerance of [.006,.008,.011,.016,.026]) {
            cv.approxPolyDP(hull,polygon,tolerance*perimeter,true)
            if (polygon.rows<5) break
            if (polygon.rows<=6) {
              const pts = polygon.data32S
              outlines.push(Array.from({length:polygon.rows},(_,j)=>[pts[2*j],pts[2*j+1]]))
              break
            }
          }
        }
        cv.approxPolyDP(hull,polygon,.04*perimeter,true)
        if (polygon.rows !== 4) continue
        const coords = polygon.data32S
        const q = upright([0,2,4,6].map(j => [coords[j],coords[j+1]]))
        const lengths = q.map((p,j) => dist(p,q[(j+1)%4]))
        if (Math.min(...lengths)<.22*Math.max(...lengths)) continue
        result.push({q,a,p:middle(q)})
      } finally { c.delete() }
    }
    return result
  } finally {
    all.delete()
    hierarchy.delete()
    polygon.delete()
    hull.delete()
  }
}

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

function acceptable(q,{width,height}) {
  const a = area(q)
  if (!(a > .025*height*height && a < 1.13*height*height)) return false
  const lengths = q.map((p,i) => dist(p,q[(i+1)%4]))
  if (Math.min(...lengths)<.10*height || Math.max(...lengths)>1.16*height ||
      a<.21*Math.max(...lengths)**2) return false
  for (let i=0;i<4;i++) {
    const [x,y] = q[i]
    if (!(x>=-.06*height && y>=-.06*height && x<=width+.06*height && y<=1.06*height)) return false
    if (lengths[i]<.51*lengths[(i+2)%4]) return false
  }
  return true
}

// Each tile proposes its own two local grid directions. This separates
// slanted planes with different foreshortening and works across a roll.
function lattices(tiles) {
  const groups = new Map()
  for (const anchor of tiles) {
    const {p,q,a} = anchor
    const [u,v] = [1,3].map(i => [0,1].map(k => (q[i][k]+q[2][k]-q[0][k]-q[4-i][k])*.56))
    const det = u[0]*v[1]-u[1]*v[0]
    if (det < .54*a) continue
    const options = []
    for (const tile of tiles) {
      if (tile.a<a*.4 || tile.a>a*2.45) continue
      const x=tile.p[0]-p[0], y=tile.p[1]-p[1]
      const du=(x*v[1]-y*v[0])/det, dv=(y*u[0]-x*u[1])/det
      const i=Math.round(du), j=Math.round(dv)
      const offset = Math.hypot(du-i,dv-j)
      if (Math.abs(i)>2 || Math.abs(j)>2 || offset>.41) continue
      options.push({i,j,offset,tile})
    }
    if (options.length<5) continue
    for (let col=0;col<3;col++) for (let row=0;row<3;row++) {
      const cells = []
      for (const t of options) {
        const i=t.i+col, j=t.j+row
        if (i<0 || i>2 || j<0 || j>2) continue
        const k = i+3*j
        if (!cells[k] || cells[k].offset > t.offset) cells[k] = {...t,i,j}
      }
      const found = cells.filter(Boolean)
      if (found.length<5 || new Set(found.map(t=>t.i)).size<3 ||
          new Set(found.map(t=>t.j)).size<3) continue
      const key = found.map(t => t.tile.id).sort((a,b) => a-b).join('/')
      const score = found.reduce((s,t) => s+1-t.offset*.65,0)
      if (!groups.has(key) || groups.get(key).score<score) groups.set(key,{found,score})
    }
  }
  return [...groups.values()].sort((a,b)=>b.score-a.score)
}

function stickerPlanes(cv,image,own,strips) {
  const {height:h} = image
  const src = own(cv.matFromImageData(image)), edge = own(new cv.Mat())
  cv.GaussianBlur(src,src,new cv.Size(5,5),0)
  cv.Canny(src,edge,25,65)
  cv.morphologyEx(edge,edge,cv.MORPH_CLOSE,own(cv.Mat.ones(3,3,cv.CV_8U)))
  // The two contours of one sticker must only count as one piece of evidence.
  const tiles = []
  for (const t of contours(cv,edge,h*h*.0022,h*h*.13).sort((a,b)=>b.a-a.a)) {
    if (t.a>h*h*.012 && strips.length<28) strips.push(t.q)
    if (tiles.some(u => dist(u.p,t.p)<Math.sqrt(t.a)*.4)) continue
    tiles.push({...t,id:tiles.length})
    if (tiles.length>=60) break
  }
  const planes = [], complete = []
  for (const {found,score} of lattices(tiles).slice(0,60)) {
    // A good plane already explains these sticker centers. Re-fitting
    // smaller subsets of it cannot reveal a different side of the cube.
    if (complete.some(ids=>found.every(t=>ids.has(t.tile.id)))) continue
    const from = own(cv.matFromArray(found.length,1,cv.CV_32FC2,found.flatMap(t=>[t.i+.5,t.j+.5])))
    const to = own(cv.matFromArray(found.length,1,cv.CV_32FC2,found.flatMap(t=>t.tile.p)))
    const transform = own(cv.findHomography(from,to,0))
    if (transform.empty()) continue
    const m = transform.data64F
    const point = (x,y) => {
      const w=m[6]*x+m[7]*y+m[8]
      return [(m[0]*x+m[1]*y+m[2])/w,(m[3]*x+m[4]*y+m[5])/w]
    }
    const q = [point(0,0),point(3,0),point(3,3),point(0,3)]
    if (!acceptable(q,image)) continue
    let residual = 0
    if (found.some(t => {
      const p=point(t.i+.5,t.j+.5)
      const unit=Math.sqrt(t.tile.a)
      const cellArea=area([point(t.i,t.j),point(t.i+1,t.j),point(t.i+1,t.j+1),point(t.i,t.j+1)])
      const deviation = dist(p,t.tile.p)/unit
      residual += deviation
      return deviation>.17 || cellArea<t.tile.a*.74 || cellArea>t.tile.a*2.3
    })) continue
    // A strip on an adjacent plane can appear to extend a row. Prefer
    // the grid whose centers actually lie on one perspective plane.
    const quad = upright(q)
    const pose = fitPose(cv,[{side:'F',quad}],image.width,image.height)
    if (!pose) continue
    const strong = found.length>=7 && pose.residual<.055 && residual<.38
    if (strong) complete.push(new Set(found.map(t=>t.tile.id)))
    // A few stickers across two planes can form a plausible but oversized
    // grid. Let a cleaner color boundary take priority over a poor fit.
    const confidence = score-residual*4-pose.residual*18
    planes.push({quad,score:confidence,strong,weak:!strong && confidence<3.4,neighbors:pose.neighbors})
  }
  return planes.sort((a,b)=>b.score-a.score).filter((v,i,all) =>
    !all.slice(0,i).some(u=>dist(middle(u.quad),middle(v.quad))<Math.sqrt(area(v.quad))*.46))
}

function junctions(image,q) {
  const point = squareMap(q), {data,width} = image
  const value = (u,v) => {
    const [x,y] = point(u,v)
    const i = (Math.round(y)*width+Math.round(x))*4
    return Math.max(data[i],data[i+1],data[i+2])
  }
  let gaps = 0
  for (const u of [1,2]) for (const v of [1,2]) {
    const light = Math.max(value(u-.36,v),value(u+.36,v),value(u-.36,v-.36),value(u+.36,v+.36))
    let dark = 0
    for (let i=-4;i<=4;i++) for (let j=-4;j<=4;j++) {
      if (value(u+i*.04,v+j*.04)<.82*light) dark++
    }
    if (dark>=3) gaps++
  }
  return gaps
}

// A single band can have dark seams along its length, but it has no
// three-way split across its width. Look for contrast across BOTH sets of
// dividers. On a stickerless face it may exist only at the four recesses.
function divided({width,height,data},q) {
  const point = squareMap(q)
  const sample = (u,v) => {
    const [x,y] = point(u,v)
    if (x<0 || y<0 || x>width-1 || y>height-1) return -1
    return (Math.round(y)*width+Math.round(x))*4
  }
  function split(vertical,line,t) {
    const at = u=>vertical ? sample(u,t) : sample(t,u)
    const left = at(line-.28), right = at(line+.28)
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
  for (const vertical of [true,false]) for (const line of [1,2]) {
    let hits = 0
    for (const t of [.5,1.5,2.5]) if (split(vertical,line,t)) hits++
    // Several samples of one recess count as just one intersection.
    if (hits<2) for (const t of [1,2]) {
      if ([0,-.06,.06].some(d=>split(vertical,line,t+d))) hits++
    }
    if (hits<2) return false
  }
  for (const vertical of [true,false]) {
    if ([.4,.6,2.4,2.6].every(t=>middleSeam(vertical,t))) return false
  }
  return true
}

// With two faces, the shared edge joins one of three opposite pairs of
// outline vertices. With three faces, every other vertex connects to a
// common interior corner. Fit both possible triples. The interior point
// is an output of the 3D fit and never an assumed center of the outline.
function outlinePlanes(cv,image,outline) {
  let best = [], quality = 0
  function consider(group) {
    if (group.length<=quality) return
    const pose = fitPose(cv,group,image.width,image.height)
    if (!pose || pose.residual>.055) return
    const score = group.length-pose.residual*8
    if (score<=quality || !pose.projected.every(v=>supportedView(image,v))) return
    quality = score
    best = pose.projected.map(v=>({quad:upright(v.quad),score:8}))
  }
  for (let i=0;outline.length===6 && i<3;i++) {
    const [a,b,c,d,e,f] = outline.map((_,j)=>outline[(i+j)%6])
    consider([{side:'F',quad:[a,b,e,f]},{side:'R',quad:[b,c,d,e]}])
    if (i<2) consider([{side:'F',quad:[a,null,e,f]},
      {side:'U',quad:[b,c,null,a]},{side:'R',quad:[null,c,d,e]}])
  }
  if (best.length) return best

  // At a shallow tilt one end of a shared edge can lie almost on a
  // straight silhouette. Discard an unreliable kink and fit the two
  // faces from five measured corners. Both grids still need dividers,
  // recessed intersections and readable stickers in the image.
  if (outline.length===6) {
    const bends = outline.map((v,i)=>{
      const a=outline[(i+5)%6], b=outline[(i+1)%6]
      return (dist(a,v)+dist(v,b))/dist(a,b)
    })
    const skip = bends.indexOf(Math.min(...bends))
    if (bends[skip]>1.02) return []
    outline = outline.filter((_,i)=>i!==skip)
  }
  const lengths = outline.map((p,i)=>dist(p,outline[(i+1)%5]))
  const edge = lengths.indexOf(Math.max(...lengths))
  const [f,a,b,c,d] = outline.map((_,i)=>outline[(edge+1+i)%5])
  consider([{side:'F',quad:[a,b,null,f]},{side:'R',quad:[b,c,d,null]}])
  return best
}

// On a solved stickerless cube the outer color boundary is often clearer
// than the seams. Find each color separately, including away from the image
// center. A plain colored rectangle does not have recessed intersections.
function solidPlanes(cv,image,own,strips) {
  const {width:w,height:h,data} = image
  const mask = own(new cv.Mat(h,w,cv.CV_8U))
  const kernel = own(cv.Mat.ones(9,9,cv.CV_8U))
  const regions = new Uint8Array(w*h)
  const counts = new Uint32Array(6)
  for (let i=0;i<regions.length;i++) {
    const r=data[i*4], g=data[i*4+1], b=data[i*4+2]
    const v=Math.max(r,g,b), d=v-Math.min(r,g,b)
    if (v<60) continue
    let group
    const hue = !d ? 0 : v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d
    // A hand or dark wood can join the cube to its background in the
    // silhouette mask. Require stronger saturation in dim reds and
    // oranges here, without throwing away measured sticker values.
    const mutedWarm = hue<.78 && d<v*(v<155 ? .81 : .68)
    if (v>=130 && white(hue*60,d/v,v)) group=1
    else if (d>v*.42 && !mutedWarm) {
      // Red and orange are opposite on a standard cube, so a solved pair
      // can share a search mask. The actual samples retain the original hue.
      group = hue<.65 || hue>5.25 ? 2 : hue<yellowLimit/60 ? 3 : hue<2.94 ? 4 : 5
    } else continue
    regions[i]=group
    counts[group]++
  }
  const planes = [], outlines = []
  // The combined silhouette can recover a mixed face whose individual
  // colors only form narrow rectangles or L shapes.
  for (let group=0;group<counts.length;group++) {
    if (group && counts[group]<h*h*.022) continue
    const dest = mask.data
    for (let i=0;i<dest.length;i++) dest[i] = (group ? regions[i]===group : regions[i]) ? 255 : 0
    cv.morphologyEx(mask,mask,cv.MORPH_CLOSE,kernel)
    for (const {q} of contours(cv,mask,h*h*.009,h*h*1.12,true,!group && outlines)) {
      if (group && strips.length<48) strips.push(q)
      if (!acceptable(q,image)) continue
      if (!group) {
        // The combined silhouette is only a face near square-on. At
        // a corner it can enclose two planes and span their shared edge.
        const across = dist(q[0],q[1])+dist(q[3],q[2])
        const down = dist(q[0],q[3])+dist(q[1],q[2])
        if (Math.max(across,down)>1.12*Math.min(across,down)) continue
        const skew = Math.hypot(...q[0].map((x,k)=>x-q[1][k]+q[2][k]-q[3][k]))
        if (skew>.046*Math.min(across,down)) continue
      }
      const gaps = junctions(image,q)
      if (gaps>=2 && divided(image,q)) planes.push({quad:q,score:3+gaps,weak:gaps<3})
    }
  }
  for (const outline of outlines) planes.push(...outlinePlanes(cv,image,outline))
  // After a turn, one color can fill a whole row and another the other
  // two rows. Join these only if the seam lies at a projected third and
  // the resulting face still has the recessed 3×3 grid intersections.
  for (let i=0;i<strips.length;i++) for (const b of strips.slice(i+1)) {
    const a = strips[i]
    for (let u=0;u<4;u++) for (let v=0;v<4;v++) {
      const length = dist(a[u],a[(u+1)%4])
      if (dist(a[u],b[(v+1)%4])>length*.13 || dist(a[(u+1)%4],b[v])>length*.13) continue
      const q=[a[(u+2)%4],a[(u+3)%4],b[(v+2)%4],b[(v+3)%4]]
      if (!acceptable(q,image)) continue
      const p = squareMap(q)
      if (![1,2].some(k => dist(p(3,k),a[u])<.13*length && dist(p(0,k),a[(u+1)%4])<.13*length)) continue
      const gaps = junctions(image,q)
      if (gaps>=2 && divided(image,q)) planes.push({quad:upright(q),score:3+gaps,weak:gaps<3})
    }
  }
  return planes
}

// Count tile centers with an actual boundary across the requested edge.
// A cropped edge gives no evidence either way.
function boundary({width,height,data},quad,edge) {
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

// When one band is intact but the rest of a face is split by matching
// colors on the next side, extrapolate the band and verify the missing
// intersections and the outer silhouette in the image.
function extendBands(cv,image,strips) {
  const planes = []
  for (const strip of strips) for (let i=0;i<4;i++) {
    const [a,b,c,d] = strip.map((_,k)=>strip[(i+k)%4])
    const width = dist(a,b)
    const ratio = 2*width/(dist(b,c)+dist(a,d))
    if (width<image.height*.28 || ratio<1.22 || ratio>4.2) continue
    const factor = ratio>2.35 ? 3 : 1.5
    const extend = (p,q) => p.map((v,k)=>v+(q[k]-v)*factor)
    const quad = [a,b,extend(b,c),extend(a,d)]
    if (!acceptable(quad,image) || junctions(image,quad)<3 || !divided(image,quad)) continue
    const pose = fitPose(cv,[{side:'F',quad}],image.width,image.height)
    if (!pose || pose.residual>.075) continue
    if (boundary(image,quad,2)>=2) {
      // Both directions can have an edge. Extending onto a neighboring
      // face tends to cut through stickers instead of finding their centers.
      const {uncertain} = read(image,{quad})
      planes.push({quad:upright(quad),score:4-pose.residual*15,
        weak:uncertain.length>=2,penalty:uncertain.length ? .25 : 0})
    }
  }
  return planes
}

function read(image,{side,quad}) {
  const {width,height,data} = image
  const point = squareMap(quad)
  const uncertain = []
  const samples = Array.from({length:9},(_,i) => {
    const channels = [[],[],[]]
    // Avoid a center logo, the rounded corners, and neighboring faces.
    const step = i===4 ? .04 : .029
    const radius = i===4 ? 8 : 6
    for (let dy=-radius;dy<=radius;dy++) for (let dx=-radius;dx<=radius;dx++) {
      if (i===4 && (Math.max(Math.abs(dx),Math.abs(dy))<7 ||
                    Math.min(Math.abs(dx),Math.abs(dy))>4)) continue
      const [x,y] = point(i%3+.5+dx*step,Math.floor(i/3)+.5+dy*step)
      if (!(x>=0 && y>=0 && x<=width-1 && y<=height-1)) continue
      const offset = (Math.round(y)*width+Math.round(x))*4
      for (let k=0;k<3;k++) channels[k].push(data[offset+k])
    }
    channels.forEach(a=>a.sort((a,b)=>a-b))
    const n=channels[0].length, median=channels.map(a=>a[Math.floor(n/2)] ?? 0)
    const tail=Math.floor(n*(i===4 ? .20 : .10))
    const [h,s,v] = hsv(median)
    // A muted warm patch (often a finger or background) is poor evidence
    // for a saturated red/orange tile, even if the entire patch is covered.
    const muted = (h<47 || h>335) && !white(h,s,v) && s<.68
    if (n<40 || v<55 || muted || (white(h,s,v) && v<120) ||
        channels.some(a=>a[n-1-tail]-a[tail]>76)) uncertain.push(i)
    return median
  })
  return {side,samples,uncertain}
}

// A predicted square needs independent pixel evidence. In particular, a
// single narrow band cannot explain a whole cube unless the larger side
// its tilt implies also has a real 3x3 pattern in the expected place.
function supportedView(image,view,paired=false) {
  const {quad} = view
  if (!acceptable(quad,image) || junctions(image,quad)<(paired ? 2 : 3) ||
      !divided(image,quad)) return
  const extra = read(image,view)
  if (extra.uncertain.length<=(paired ? 3 : 2)) return extra
}

export function detect(cv,image) {
  const mats = []
  const own = mat => { mats.push(mat); return mat }
  const {width,height} = image
  try {
    const strips = []
    const found = stickerPlanes(cv,image,own,strips)
    // Solved faces with faint seams still need the full color pass. Skip
    // it when strong tile grids already account for every expected side.
    const front = found[0]
    const covered = front?.strong && front.neighbors.every(n=>found.some(v=>
      v!==front && v.strong && adjoining(front.quad,v.quad)?.side===n.side))
    if (!covered && found.length<3) found.push(...solidPlanes(cv,image,own,strips))
    if (!found.some(v=>!v.weak)) found.push(...extendBands(cv,image,strips))
    const center = [width/2,height/2]
    const planes = []
    // A fragment with two visible junctions can support an adjacent
    // plane but cannot displace a complete grid with the same center.
    for (const plane of found.sort((a,b)=>Number(!!a.weak)-Number(!!b.weak) || b.score-a.score)) {
      const quad = plane.quad
      const pos = middle(quad), span = Math.sqrt(area(quad))
      const offset = dist(pos,center)/height
      if (offset>.55 || planes.some(other=>dist(pos,other.pos)<span*.28)) continue
      planes.push({...plane,pos,rank:span*(1-offset*.7+plane.score*.035-(plane.penalty||0))})
    }
    planes.sort((a,b)=>b.rank-a.rank)
    let best
    for (const front of planes) {
      if (front.weak) continue
      const primary = {side:'F',quad:front.quad}
      const adjacent = []
      for (const other of planes) {
        if (other===front) continue
        const link = adjoining(front.quad,other.quad)
        if (link && !adjacent.some(v=>v.side===link.side)) adjacent.push(link)
      }
      const groups = []
      for (const v of adjacent) for (const w of adjacent) {
        if (v.side<w.side && adjoining(v.quad,w.quad)) groups.push([primary,v,w])
      }
      groups.push(...adjacent.map(v=>[primary,v]),[primary])
      for (const group of groups) {
        if (group.length <= (best?.views.length || 0)) break
        const pose = fitPose(cv,group,width,height)
        // Reject background grids at the edge of the camera. Check the
        // center of the whole cube, not each of its visible side faces.
        if (!pose || pose.center.some(v=>Math.abs(v)>.39)) continue
        // A contour only proposes a plane. Sample exclusively on the
        // projected unit squares of one rigid cube, including shared edges.
        if (pose.projected.some(v=>!acceptable(v.quad,image) || !divided(image,v.quad))) continue
        const views = pose.projected.map(view=>read(image,view))
        if (views[0].uncertain.length>4 || views.slice(1).some(v=>v.uncertain.length>3)) continue
        // A row shifted onto another plane can still give a good square
        // fit. Discard a fragment if it projects a whole neighboring face
        // into the background with neither junctions nor an outer edge.
        if (views.length===1 && views[0].uncertain.length && pose.neighbors.some(n=>
          acceptable(n.quad,image) && junctions(image,n.quad)<2 &&
          boundary(image,n.quad,'URDL'.indexOf(n.side))===0)) continue
        let support
        if (views.length===1 && !pose.projected[0].dominant) {
          support = pose.neighbors.filter(n=>n.dominant).map(n=>supportedView(image,n)).find(Boolean)
          if (!support) continue
        }
        best = {views,pose,support}
        break
      }
      if (best?.views.length===3) break
    }
    if (!best) return {missing:true}

    // Prefer measured planes. Only after choosing the best measured group
    // can its pose help find a partially covered neighbor. Still require
    // visible grid intersections, and sample only actual camera pixels.
    const {views,pose,support} = best
    const measured = views.length
    if (support) views.push(support)
    for (const neighbor of pose.neighbors) {
      if (views.length===3 || neighbor.side===support?.side) continue
      const extra = supportedView(image,neighbor,measured>1)
      if (extra) views.push(extra)
    }
    return {views,orientation:pose.orientation,size:pose.size,focal:pose.focal,center:pose.center,lens:pose.lens}
  } finally {
    for (const mat of mats) mat.delete()
  }
}
