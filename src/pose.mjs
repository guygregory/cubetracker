import {apply, cameraPoint, clamp, corners, cross, facePoint, frames, identity, multiply, rotate, scale, transpose, unit} from './geometry.mjs'

// Match edges in reverse winding. For example the front face's right edge
// runs down and the right face's left edge runs up. Reindex the neighbor so
// all grids are in one local coordinate system, regardless of camera roll.
const neighbor = ['U','R','D','L']
const links = neighbor.map((side,i) => {
  const end = corners.F[(i+1)%4]
  return corners[side].findIndex(p => p.every((n,k) => n === end[k]))
})
const dist = ([x,y],[u,v]) => Math.hypot(x-u,y-v)
export function adjoining(front,other) {
  let best
  for (let i=0;i<4;i++) {
    const a = front[i], b = front[(i+1)%4], length = dist(a,b)
    for (let j=0;j<4;j++) {
      const c = other[j], d = other[(j+1)%4]
      const error = Math.max(dist(a,d),dist(b,c))/length
      if (error > .19 || (best && error >= best.error)) continue
      const offset = (j-links[i]+4)%4
      best = {side:neighbor[i], quad:other.map((_,k) => other[(k+offset)%4]), error}
    }
  }
  return best
}

// Estimate one camera pose for all visible faces. OpenCV's camera looks
// along +Z with +Y down. Convert to the renderer's +Y up, +Z toward us.
export function fitPose(cv,views,width,height,focal) {
  // An outline can leave the common corner inside the image unmeasured.
  // Only real image coordinates participate in the pose fit.
  const world = [], pixels = []
  for (const {side,quad} of views) for (const [i,p] of quad.entries()) if (p) {
    world.push(corners[side][i])
    pixels.push(p)
  }
  const lens = solveCamera(cv,world,pixels,width,height,null,focal)
  if (!lens) return
  const error = Math.max(...world.map((p,i)=>dist(pixels[i],cameraPoint(lens,p))))*lens.origin[2]/lens.focal
  if (error<.14) return projection(lens,views.map(v=>v.side),error)
}

// A partial lattice can have too few independent centers to fit a
// homography. Use the corners of the individual tiles as well. Their
// contours end slightly inside each cell, especially on rounded cubes.
export function fitTiles(cv,tiles,{width,height},focal) {
  let ux=0, uy=0, vx=0, vy=0
  for (const a of tiles) for (const b of tiles) {
    const dx=a.tile.p[0]-b.tile.p[0], dy=a.tile.p[1]-b.tile.p[1]
    if (a.j===b.j && a.i>b.i) { ux+=dx; uy+=dy }
    if (a.i===b.i && a.j>b.j) { vx+=dx; vy+=dy }
  }
  if (ux*vy-uy*vx<1) return []
  const world=[], pixels=[]
  for (const {i,j,tile:{p,q}} of tiles) {
    // Select the top left corner along the measured lattice axes.
    const scores=q.map(([x,y])=>(x-p[0])*(vy-uy)+(y-p[1])*(ux-vx))
    const first=scores.indexOf(Math.min(...scores))
    const point=(u,v)=>facePoint('F',(i-1+u)/3,(j-1+v)/3)
    // Give the center greater weight than the inset, rounded corners.
    for (let k=0;k<3;k++) {
      world.push(point(0,0))
      pixels.push(p)
    }
    for (const [k,[u,v]] of [[-.4,-.4],[.4,-.4],[.4,.4],[-.4,.4]].entries()) {
      world.push(point(u,v))
      pixels.push(q[(first+k)%4])
    }
  }
  const lens=solveCamera(cv,world,pixels,width,height,null,focal)
  if (!lens) return []
  let residual=0
  for (const [k,point] of world.entries()) {
    const error=dist(cameraPoint(lens,point),pixels[k])*lens.origin[2]/lens.focal
    if (error>(k%7<3 ? .054 : .09)) return []
    residual+=error/world.length
  }
  // Missing a row or column leaves multiple possible placements. The
  // image must resolve which one has the correct dividers and silhouette.
  const positions=axis=>{
    const ids=tiles.map(tile=>tile[axis])
    const lo=Math.min(...ids), hi=Math.max(...ids)
    return Array.from({length:3-hi+lo},(_,i)=>i-lo)
  }
  const [x,y,z]=lens.origin
  const result=[]
  for (const i of positions('i')) for (const j of positions('j')) {
    const [a,b,c]=apply(lens.basis,[-i/3,j/3,0])
    const shifted={...lens,origin:[x+a,y+b,z-c]}
    result.push({quad:corners.F.map(p=>cameraPoint(shifted,p)),residual,lens:shifted})
  }
  return result
}

// A previous camera estimate lets us refine the same rigid cube directly
// from visible grid intersections, even when a corner is outside the image.
export function solveCamera(cv,world,pixels,width,height,seed,focal=seed?.focal ?? width*1.18) {
  const mats = []
  function own(m) { mats.push(m); return m }
  try {
    const camera = own(cv.matFromArray(3,3,cv.CV_64F,[focal,0,width/2,0,focal,height/2,0,0,1]))
    const object = own(cv.matFromArray(world.length,1,cv.CV_64FC3,world.flat()))
    const image = own(cv.matFromArray(pixels.length,1,cv.CV_64FC2,pixels.flat()))
    const rv = own(new cv.Mat()), tv = own(new cv.Mat()), rotation = own(new cv.Mat())
    const distortion = own(new cv.Mat())
    // A pair missing one end of its shared edge has only five distinct
    // corners. The iterative solver needs a starting pose in that case.
    const partial = !seed && pixels.length===6
    if (seed) {
      const [u,v,w] = transpose(seed.basis)
      const [x,y,z] = seed.origin
      const initial = own(cv.matFromArray(3,3,cv.CV_64F,[...u,...v.map(a=>-a),...w.map(a=>-a)]))
      cv.Rodrigues(initial,rv)
      tv.create(3,1,cv.CV_64F)
      tv.data64F.set([x,-y,z])
    }
    if (partial && !cv.solvePnP(object,image,camera,distortion,rv,tv,false,cv.SOLVEPNP_EPNP)) return
    if (!cv.solvePnP(object,image,camera,distortion,rv,tv,partial || !!seed,cv.SOLVEPNP_ITERATIVE)) return
    cv.Rodrigues(rv,rotation)
    const [x,y,z] = tv.data64F
    const m = rotation.data64F
    const basis = [0,1,2].map(i => [m[i],-m[3+i],-m[6+i]])
    const size = focal/z
    if (!(size > height*.11 && size < height*1.25)) return
    return {basis,origin:[x,-y,z],width,height,focal}
  } catch {
    // A degenerate contour can make the solver reject its input. It must
    // not stop the camera or affect the last confirmed cube.
    return undefined
  } finally {
    for (const m of mats) m.delete()
  }
}

export function projection(lens,sides=[],residual=0) {
  const {focal,width,height,basis,origin:[x,minusY,z]} = lens
  const y = -minusY
  const project = p => cameraPoint(lens,p)
  // Recenter the view ray. An off-center cube should have the same
  // visible sides when the replica is drawn in the middle of its panel.
  const forward = unit([-x,y,z])
  const right = unit(cross([0,1,0],forward))
  const up = cross(forward,right)
  let orientation = multiply(transpose([right,up,forward]),basis)
  const depth = Math.hypot(x,y,z)
  if (sides.some(side => apply(orientation,frames[side][0])[2]*depth <= .46)) return
  // A continuous track keeps its original axes. Taper noisy small tilts
  // equally for any of the six faces that comes square-on, preserving roll.
  const front = orientation.find(axis=>Math.abs(axis[2])>.95)
  if (sides.length<=1 && front) {
    const normal = front[2]>0 ? front : scale(front,-1)
    const axis = cross(normal,identity[2])
    const angle = Math.atan2(Math.hypot(...axis),normal[2])
    const tilt = Math.max(...orientation.filter(v=>v!==front).map(v=>Math.abs(v[2])))
    const t = clamp((tilt-Math.min(.095,.35/depth))/.14,0,1)
    if (t<1) orientation = multiply(rotate(unit(axis),angle*(1-t*t*(3-2*t))),orientation)
  }
  const facing = side => apply(orientation,frames[side][0])[2]
  const widest = Math.max(...orientation.map(axis=>Math.abs(axis[2])))
  const surface = side => ({side,quad:corners[side].map(project),dominant:facing(side)+.055>=widest})
  const projected = sides.map(surface)
  // While tracking, the original front can turn right out of sight.
  // Keep the same physical axes and test whichever sides are facing us.
  const candidates = sides.length ? neighbor : ['F',...neighbor,'B']
  const neighbors = candidates.filter(side=>!sides.includes(side) && facing(side)>.5/depth+.15).map(surface)
  const center = project([0,0,0]).map((p,i)=>(p-(i?height:width)/2)/height)
  return {orientation,center,size:focal/depth/height,focal:focal/height,residual,neighbors,projected,lens}
}
