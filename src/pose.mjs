import {apply, cameraPoint, clamp, corners, cross, frames, identity, interpolate, multiply, rotate, transpose, unit} from './geometry.mjs'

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
export function fitPose(cv,views,width,height) {
  const focal = width*1.18
  // An outline can leave the common corner inside the image unmeasured.
  // Only real image coordinates participate in the pose fit.
  const world = [], pixels = []
  for (const {side,quad} of views) for (const [i,p] of quad.entries()) if (p) {
    world.push(corners[side][i])
    pixels.push(p)
  }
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
    const partial = views.length===2 && pixels.length===6
    if (partial && !cv.solvePnP(object,image,camera,distortion,rv,tv,false,cv.SOLVEPNP_EPNP)) return
    if (!cv.solvePnP(object,image,camera,distortion,rv,tv,partial,cv.SOLVEPNP_ITERATIVE)) return
    cv.Rodrigues(rv,rotation)
    const [x,y,z] = tv.data64F
    const m = rotation.data64F
    const basis = [0,1,2].map(i => [m[i],-m[3+i],-m[6+i]])
    const size = focal/z
    if (!(size > height*.11 && size < height*1.25)) return
    const lens = {basis,origin:[x,-y,z],width,height,focal}
    const project = p => cameraPoint(lens,p)
    const projections = world.map(project)
    const error = Math.max(...pixels.map((p,i) => dist(p,projections[i])))/size
    if (!(error < .14)) return

    // Recenter the view ray. An off-center cube should have the same
    // visible sides when the replica is drawn in the middle of its panel.
    const forward = unit([-x,y,z])
    const right = unit(cross([0,1,0],forward))
    const up = cross(forward,right)
    let orientation = multiply(transpose([right,up,forward]),basis)
    const depth = Math.hypot(x,y,z)
    if (views.some(v => apply(orientation,frames[v.side][0])[2]*depth <= .46)) return
    // Rounded corners make small tilts noisy. Taper them continuously near
    // square-on, preserving roll and full tilt when the side becomes visible.
    if (views.length===1 && orientation[2][2]>.95) {
      const [u,v] = orientation
      const roll = rotate(identity[2],Math.atan2(u[1]-v[0],u[0]+v[1]))
      const tilt = Math.max(Math.abs(u[2]),Math.abs(v[2]))
      const t = clamp((tilt-Math.min(.095,.35/depth))/.14,0,1)
      orientation = interpolate(roll,orientation,t*t*(3-2*t))
    }
    const facing = side => apply(orientation,frames[side][0])[2]
    const widest = Math.max(...orientation.map(axis=>Math.abs(axis[2])))
    const surface = side => ({side,quad:corners[side].map(project),dominant:facing(side)+.055>=widest})
    const projected = views.map(v=>surface(v.side))
    const neighbors = neighbor.filter(side => !views.some(v=>v.side===side) &&
      facing(side) > .5/depth+.15).map(surface)
    const center = project([0,0,0]).map((p,i)=>(p-(i?height:width)/2)/height)
    return {orientation,center,size:focal/depth/height,focal:focal/height,
      residual:error,neighbors,projected,lens}
  } catch {
    // A degenerate contour can make the solver reject its input. It must
    // not stop the camera or affect the last confirmed cube.
    return undefined
  } finally {
    for (const m of mats) m.delete()
  }
}
