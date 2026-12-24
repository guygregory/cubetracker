import {adjoining,fitPose,fitTiles,projection} from './pose.mjs'
import {cameraPoint,corners} from './geometry.mjs'
import {refine} from './refine.mjs'
import {white,yellowLimit} from './colors.mjs'
import {acceptable,area,boundary,dist,divided,junctions,read,silhouette,squareMap,supportedView,trackedView} from './grid.mjs'

// Work in camera pixels until a set of neighboring planes has been matched.
// Every quad winds clockwise in the image. Start at the most upright corner.
const middle = q => [0,1].map(k => (q[0][k]+q[1][k]+q[2][k]+q[3][k])/4)
const upright = q => {
  if (area(q)<0) q.reverse()
  const score = q.map(([x,y]) => x+y)
  const first = score.indexOf(Math.min(...score))
  return q.slice(first).concat(q.slice(0,first))
}

function contours(cv,mask,lo,hi,{solid=false,outlines,x=0,y=0}={}) {
  const all = new cv.MatVector(), hierarchy = new cv.Mat()
  const polygon = new cv.Mat(), hull = new cv.Mat()
  const result = []
  try {
    cv.findContours(mask,all,hierarchy,solid ? cv.RETR_EXTERNAL : cv.RETR_LIST,
      cv.CHAIN_APPROX_SIMPLE,new cv.Point(x,y))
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

// Each tile proposes its own two local grid directions. This separates
// slanted planes with different foreshortening and works across a roll.
function lattices(tiles) {
  const groups = new Map()
  for (const anchor of tiles) {
    const {p,q,a} = anchor
    const [u,v] = [1,3].map(i => [0,1].map(k => (q[i][k]+q[2][k]-q[0][k]-q[4-i][k])*.58))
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
    if (options.length<3) continue
    for (let col=0;col<3;col++) for (let row=0;row<3;row++) {
      const cells = []
      for (const t of options) {
        const i=t.i+col, j=t.j+row
        if (i<0 || i>2 || j<0 || j>2) continue
        const k = i+3*j
        if (!cells[k] || cells[k].offset > t.offset) cells[k] = {...t,i,j}
      }
      const found = cells.filter(Boolean)
      if (found.length<3 || new Set(found.map(t=>t.i)).size<2 ||
          new Set(found.map(t=>t.j)).size<2) continue
      const key = found.map(t => t.tile.id).sort((a,b) => a-b).join('/')
      const score = found.reduce((s,t) => s+1-t.offset*.65,0)
      if (!groups.has(key) || groups.get(key).score<score) groups.set(key,{found,score})
    }
  }
  return [...groups.values()].sort((a,b)=>b.score-a.score)
}

function stickerPlanes(cv,image,own,strips,partial) {
  const {height:h} = image
  const src = own(cv.matFromImageData(image)), edge = own(new cv.Mat())
  cv.GaussianBlur(src,src,new cv.Size(5,5),0)
  cv.Canny(src,edge,18,38)
  // A shallow groove or a change of hue may have little luminance
  // contrast. Include local changes in any color channel before closing.
  const wider=own(new cv.Mat())
  cv.morphologyEx(src,wider,cv.MORPH_GRADIENT,own(cv.Mat.ones(5,5,cv.CV_8U)))
  const contrast=wider.data, maskEdge=edge.data
  for (let n=0;n<maskEdge.length;n++) {
    const i=n*4
    if (Math.max(contrast[i],contrast[i+1],contrast[i+2])>22) maskEdge[n]=255
  }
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
  const ranked = lattices(tiles)
  partial.push(...ranked.slice(0,10))
  const full = ranked.filter(({found})=>found.length>=5 && new Set(found.map(t=>t.i)).size===3 &&
    new Set(found.map(t=>t.j)).size===3)
  for (const {found,score} of full.slice(0,60)) {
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
      return deviation>.17 || cellArea<t.tile.a*.74 || cellArea>t.tile.a*2.55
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
  const mask = own(new cv.Mat())
  const kernel = own(cv.Mat.ones(9,9,cv.CV_8U))
  const regions = new Uint8Array(w*h)
  const bounds = Array.from({length:6},()=>({count:0,left:w,right:0,top:h,bottom:0}))
  for (let i=0;i<regions.length;i++) {
    const r=data[i*4], g=data[i*4+1], b=data[i*4+2]
    const v=Math.max(r,g,b), d=v-Math.min(r,g,b)
    if (v<60) continue
    let group
    const hue = !d ? 0 : v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d
    // A hand or dark wood can join the cube to its background in the
    // silhouette mask. Require stronger saturation in dim reds and
    // oranges here, without throwing away measured sticker values.
    const mutedWarm = hue<.78 && d<v*(v<155 ? .83 : .78)
    if ((v>=182 || (d<.23*v && v>=135)) && white(hue*60,d/v,v)) group=1
    else if (d>v*.42 && !mutedWarm) {
      // Red and orange are opposite on a standard cube, so a solved pair
      // can share a search mask. The actual samples retain the original hue.
      group = hue<.65 || hue>5.25 ? 2 : hue<yellowLimit/60 ? 3 : hue<2.94 ? 4 : 5
    } else continue
    regions[i]=group
    const box=bounds[group], x=i%w, y=(i-x)/w
    box.count++
    box.left=Math.min(box.left,x)
    box.right=Math.max(box.right,x)
    box.top=Math.min(box.top,y)
    box.bottom=y
  }
  const planes = [], outlines = []
  for (const b of bounds.slice(1)) {
    const all=bounds[0]
    all.count+=b.count
    all.left=Math.min(all.left,b.left)
    all.top=Math.min(all.top,b.top)
    all.right=Math.max(all.right,b.right)
    all.bottom=Math.max(all.bottom,b.bottom)
  }
  // The combined silhouette can recover a mixed face whose individual
  // colors only form narrow rectangles or L shapes.
  for (const [group,box] of bounds.entries()) {
    if (!box.count || (group && box.count<h*h*.022)) continue
    // Closing each full-size color mask is expensive on a phone. The
    // 9×9 kernel touches up to eight pixels across dilation and erosion.
    const x=Math.max(0,box.left-8), y=Math.max(0,box.top-8)
    const width=Math.min(w,box.right+9)-x, height=Math.min(h,box.bottom+9)-y
    mask.create(height,width,cv.CV_8U)
    const dest = mask.data
    let n=0
    for (let j=y;j<y+height;j++) {
      const start=j*w+x
      for (let i=start;i<start+width;i++)
        dest[n++] = (group ? regions[i]===group : regions[i]) ? 255 : 0
    }
    cv.morphologyEx(mask,mask,cv.MORPH_CLOSE,kernel)
    const options = {solid:true,x,y,outlines:!group && outlines}
    for (const {q} of contours(cv,mask,h*h*.009,h*h*1.12,options)) {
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
        weak:uncertain.length>=4,penalty:uncertain.length ? .25 : 0})
    }
  }
  return planes
}

// On re-entry a whole row may still be outside the image. The center
// and three actual outer boundaries must be visible. If only three tile
// contours survived, require them to span both axes (see lattices),
// refine against the seams and verify every remaining in-frame sticker.
function reacquire(cv,image,fragments) {
  let best
  for (let {quad,lens,residual,count} of fragments) {
    if (count===3) {
      if (area(quad)<.18*image.height**2 || junctions(image,quad)<3 || !divided(image,quad,true)) continue
      for (let i=0;i<3;i++) lens=refine(cv,image,lens,['F'])
      quad = corners.F.map(p=>cameraPoint(lens,p))
    }
    if (area(quad)<.12*image.height**2) continue
    const pose = projection(lens,['F'])
    if (!pose || pose.neighbors.some(n=>n.dominant || area(n.quad)>.6*area(quad))) continue
    const view = trackedView(image,{side:'F',quad})
    // Do not explain a moving layer or a hand as the missing row. At
    // most one of the in-frame samples can be ambiguous on re-entry.
    if (!view || view.uncertain.includes(4) || view.uncertain.length>4 ||
        view.uncertain.length>view.clipped.length+1) continue
    const edges = [0,1,2,3].map(i=>boundary(image,quad,i)).filter(n=>n!=null)
    if (edges.length<3 || edges.some(n=>n<2)) continue
    const outline = silhouette(image,lens)
    if (outline<1.15) continue
    if (count===3 && (outline<1.2 || edges.reduce((a,b)=>a+b)<7 ||
        !view.clipped.length || view.uncertain.length!==view.clipped.length)) continue
    const score = count*.12+outline-residual*6-view.uncertain.length*.08
    if (!best || best.score<score) best = {pose,score,view}
  }
  if (!best) return {missing:true}
  const {pose:{orientation,center,size,focal,lens},view} = best
  return {orientation,center,size,focal,lens,views:[view]}
}

// A thumb can cover the center of the broader face while leaving an
// adjoining side intact. Require three crossings and three real edges
// on that broader grid before using it to support the narrow one.
function coveredNeighbor(image,peers) {
  for (const side of peers) {
    const view = trackedView(image,side)
    if (!view || view.uncertain.length>4 || !view.uncertain.includes(4) ||
        junctions(image,side.quad)<3) continue
    const edges = [0,1,2,3].filter(i=>boundary(image,side.quad,i)>=2)
    if (edges.length>=3) return view
  }
}

const bands = [[0,1,2],[6,7,8],[0,3,6],[2,5,8]]

export function detect(cv,image,focal) {
  const mats = []
  const own = mat => { mats.push(mat); return mat }
  const {width,height} = image
  try {
    const strips = [], partial = [], fragments = []
    const found = stickerPlanes(cv,image,own,strips,partial)
    // Solved faces with faint seams still need the full color pass. Skip
    // it when strong tile grids already account for every expected side.
    const front = found[0]
    const covered = front?.strong && front.neighbors.every(n=>found.some(v=>
      v!==front && v.strong && adjoining(front.quad,v.quad)?.side===n.side))
    if (!covered && found.length<3) found.push(...solidPlanes(cv,image,own,strips))
    if (!found.some(v=>!v.weak)) found.push(...extendBands(cv,image,strips))
    if (!found.some(v=>v.strong)) {
      for (const {found:tiles} of partial) for (const fit of fitTiles(cv,tiles,image,focal)) {
        const {quad,residual} = fit
        if (quad.some(([x,y])=>x<0 || y<0 || x>=width || y>=height))
          fragments.push({...fit,count:tiles.length})
        if (!acceptable(quad,image) || junctions(image,quad)<3 || !divided(image,quad)) continue
        const edges=[0,1,2,3].map(k=>boundary(image,quad,k)||0)
        const visible=edges.reduce((a,b)=>a+b,0)
        if (visible<8 || edges.includes(0)) continue
        const {uncertain}=read(image,{quad})
        if (uncertain.length>3) continue
        const score=2+.15*tiles.length+visible*.17-residual*30
        found.push({quad:upright(quad),score,penalty:uncertain.length*.04})
      }
    }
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
    let best, coveredPair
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
        const pose = fitPose(cv,group,width,height,focal)
        // Reject background grids at the edge of the camera. Check the
        // center of the whole cube, not each of its visible side faces.
        if (!pose || pose.residual>.068 || pose.center.some(v=>Math.abs(v)>.39)) continue
        // A contour only proposes a plane. Sample exclusively on the
        // projected unit squares of one rigid cube, including shared edges.
        if (pose.projected.some(v=>!acceptable(v.quad,image) || !divided(image,v.quad))) continue
        const views = pose.projected.map(view=>read(image,view))
        if (views[0].uncertain.length>4 || views.slice(1).some(v=>v.uncertain.length>3)) continue
        // A few stickers straddling a corner can imitate a square with
        // plausible colors. A weak lone grid must account for any large
        // neighboring plane it predicts, even at the edge of the image.
        if (views.length===1 && !front.strong && front.score<4.2 && pose.neighbors.some(n=>
          area(n.quad)>.3*area(front.quad) && junctions(image,n.quad)<2 &&
          !boundary(image,n.quad,'URDL'.indexOf(n.side)))) continue
        // A row shifted onto another plane can still give a good square
        // fit. Discard a fragment if it projects a whole neighboring face
        // into the background with neither junctions nor an outer edge.
        if (views.length===1 && views[0].uncertain.length && pose.neighbors.some(n=>
          acceptable(n.quad,image) && junctions(image,n.quad)<2 &&
          boundary(image,n.quad,'URDL'.indexOf(n.side))===0)) continue
        let support
        if (views.length===1) {
          // Two similarly large faces seen almost edge-on can line up
          // as one 3×3 grid shifted a column over the shared edge.
          // Check both squares before locking on to that interpretation.
          const [primary] = pose.projected
          const peers = pose.neighbors.filter(n=>n.dominant ||
            (area(n.quad)>.68*area(primary.quad) && acceptable(n.quad,image,true)))
          const outline = silhouette(image,pose.lens)
          const {uncertain} = views[0]
          if (peers.length) {
            support = peers.map(n=>supportedView(image,n)).find(Boolean)
            // Keep this interpretation in reserve. Prefer a directly
            // observed face or pair over one with an obscured center.
            if (!support && !coveredPair && outline>=1.18 && pose.residual<.04 &&
                !uncertain.includes(4) && junctions(image,primary.quad)>=3) {
              const covered = coveredNeighbor(image,peers)
              if (covered) coveredPair = {views,pose,support:covered}
            }
            if (!support) continue
          }
          // Pale backgrounds can resemble white plastic. In that case
          // even a perfect grid can have a weak silhouette. Narrow seams
          // may only show at the four recessed crossings. Require all
          // twelve perimeter samples as independent evidence.
          const complete = !support && !uncertain.length && outline<1.16 &&
            junctions(image,primary.quad)===4 &&
            [0,1,2,3].every(i=>boundary(image,primary.quad,i)===3)
          if (outline<(support || complete ? .82 : .94)) continue
          // With a finger over the center a grid can borrow a row from
          // another face. On a weak outline, verify the proposed fold
          // between the planes instead of following a shifted mesh.
          if (!support && outline<1.2 && uncertain.length>=2) {
            if (pose.neighbors.some(n=>boundary(image,primary.quad,'URDL'.indexOf(n.side))<2)) continue
            // Mid-turn a displaced row can align with the two rows on
            // a different plane. Don't lock on if an outer edge is
            // missing or an entire band has no usable sticker samples.
            if (outline<1.06 && (uncertain.includes(4) ||
                [0,1,2,3].some(i=>boundary(image,primary.quad,i)<2) ||
                bands.some(row=>row.every(i=>uncertain.includes(i))))) continue
          }
          if (!support && !complete && outline<1.16 && !divided(image,primary.quad,false,true)) continue
        }
        best = {views,pose,support}
        break
      }
      if (best?.views.length===3) break
    }
    best ??= coveredPair
    if (!best) return reacquire(cv,image,fragments)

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
