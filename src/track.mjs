import {detect} from './detect.mjs'
import {read,supportedView,trackedView} from './grid.mjs'
import {hsv,label} from './colors.mjs'
import {cameraPoint,distance,facePoint,sides} from './geometry.mjs'
import {projection,solveCamera} from './pose.mjs'
import {refine} from './refine.mjs'

const inside = ({width,height},[x,y])=>x>=5 && y>=5 && x<width-5 && y<height-5
const median = a=>a.sort((x,y)=>x-y)[a.length>>1]

// Follow the 4×4 grid intersections on each face. An edge shared by
// two grids is one physical feature and only gets one vote in the fit.
const grid = Object.fromEntries(sides.map(side=>[side,Array.from({length:16},(_,i)=>{
  const world = facePoint(side,i%4/3-.5,Math.floor(i/4)/3-.5)
  return {world,id:world.map(n=>Math.round(6*n)).join()}
})]))

function features({lens,views}) {
  const points = new Map()
  for (const {side} of views) for (const {world,id} of grid[side]) {
    if (points.has(id)) continue
    const pixel = cameraPoint(lens,world)
    if (inside(lens,pixel)) points.set(id,{world,pixel})
  }
  return [...points.values()]
}

// Skip the optical solve while all the junction patches are stationary.
// Keep the reference fixed during a hold so slow motion accumulates.
function unchanged(previous,gray,points) {
  const before = previous.gray.data, after = gray.data
  const width = gray.cols
  for (const {pixel:[x,y]} of points) {
    const center = Math.round(y)*width+Math.round(x)
    let error = 0
    for (let i=-4;i<=4;i+=2) for (let j=-4;j<=4;j+=2) {
      const k = center+i*width+j
      error += Math.abs(before[k]-after[k])
    }
    if (error>25*5) return false
  }
  return points.length>=5
}

function flow(cv,previous,gray,points,shift) {
  if (points.length<5) return
  const start = cv.matFromArray(points.length,1,cv.CV_32FC2,points.flatMap(p=>p.pixel))
  const end = shift ? cv.matFromArray(points.length,1,cv.CV_32FC2,
    points.flatMap(({pixel:[x,y]})=>[x+shift[0],y+shift[1]])) : new cv.Mat()
  const status = new cv.Mat(), err = new cv.Mat()
  try {
    const stop = new cv.TermCriteria(cv.TermCriteria_EPS|cv.TermCriteria_COUNT,14,.025)
    const width = shift ? 15 : 21
    cv.calcOpticalFlowPyrLK(previous.gray,gray,start,end,status,err,
      new cv.Size(width,width),shift ? 1 : 3,stop,shift ? cv.OPTFLOW_USE_INITIAL_FLOW : 0,.0001)
    const coords = end.data32F
    const pairs = []
    for (const [i,{world,pixel}] of points.entries()) {
      if (!status.data[i] || err.data32F[i]>24) continue
      const at = [coords[i*2],coords[i*2+1]]
      if (inside(previous.lens,at)) pairs.push({world,at,dx:at[0]-pixel[0],dy:at[1]-pixel[1]})
    }
    return pairs
  } finally {
    start.delete()
    end.delete()
    status.delete()
    err.delete()
  }
}

// Reject features on moving fingers or a turning layer. The remaining
// correspondences must describe a single rigid 3D motion, in pixels.
function estimate(cv,lens,pairs) {
  if (!pairs || pairs.length<5) return
  const {width,height} = lens
  const size = lens.focal/lens.origin[2]
  const dx = median(pairs.map(p=>p.dx)), dy = median(pairs.map(p=>p.dy))
  if (Math.hypot(dx,dy)>.35*size) return
  const deviation = p=>Math.hypot(p.dx-dx,p.dy-dy)
  const radius = Math.min(.24*size,Math.max(4,3*median(pairs.map(deviation))))
  let good = pairs.filter(p=>deviation(p)<radius)
  let fit
  for (let pass=0;pass<6;pass++) {
    if (good.length<5 || good.length<=pairs.length/2) return
    fit = solveCamera(cv,good.map(p=>p.world),good.map(p=>p.at),width,height,fit || lens)
    if (!fit) return
    const limit = Math.max(2.1,.024*size)
    const residuals = good.map(({world,at})=>{
      const [x,y] = cameraPoint(fit,world)
      return Math.hypot(x-at[0],y-at[1])
    })
    const worst = Math.max(...residuals)
    if (worst<=limit) break
    if (pass===5) return
    // A single moving finger can pull the initial estimate far enough
    // to reject the entire grid. Trim the worst residuals and refit
    // before applying the final pixel tolerance to all the inliers.
    const cutoff = Math.max(limit,.75*worst,median(residuals.slice()))
    good = good.filter((_,i)=>residuals[i]<=cutoff && residuals[i]<worst)
  }
  if (distance(fit.basis,lens.basis)>.48 || Math.abs(Math.log(fit.origin[2]/lens.origin[2]))>.25) return
  for (const i of [0,1]) {
    const axis = good.map(p=>p.at[i])
    if (Math.max(...axis)-Math.min(...axis)<.27*size) return
  }
  return fit
}

// Large pyramid windows can run off the image during a fast pan. Retry
// locally near the predicted points, requiring the same fit and pixel
// evidence. Never display a pose extrapolated from velocity alone.
function track(cv,previous,gray,points,now) {
  const lens = estimate(cv,previous.lens,flow(cv,previous,gray,points))
  if (lens || !previous.velocity || !previous.views.some(v=>v.clipped.length)) return lens
  const dt = Math.min(now-previous.time,150)
  const shift = previous.velocity.map(v=>v*dt)
  if (Math.hypot(...shift)>3) return estimate(cv,previous.lens,flow(cv,previous,gray,points,shift))
}

// Align the very first frame to the same grooves used while following
// motion, so a small or distant face doesn't jump after acquisition.
function acquire(cv,image,focal) {
  const found = detect(cv,image,focal)
  if (!found.views) return found
  const faces = found.views.map(v=>v.side)
  const lens = refine(cv,image,found.lens,faces)
  if (lens===found.lens) return found
  const pose = projection(lens,faces)
  if (!pose) return found
  const views = pose.projected.map(v=>read(image,v))
  if (views.some((v,i)=>v.uncertain.length>found.views[i].uncertain.length)) return found
  const {orientation,center,size} = pose
  return {views,orientation,center,size,focal:pose.focal,lens}
}

function follow(previous,image,lens) {
  const pose = projection(lens)
  const views = []
  let dominant = false
  for (const side of pose.neighbors) {
    const known = previous.views.some(v=>v.side===side.side)
    const clipped = side.quad.some(([x,y])=>x<0 || y<0 || x>=image.width || y>=image.height)
    const view = known || clipped ? trackedView(image,side) : supportedView(image,side)
    if (view) {
      views.push(view)
      dominant ||= side.dominant
    }
  }
  if (!views.some(v=>previous.views.some(p=>v.side===p.side))) return
  const poseOnly = views.every(v=>v.uncertain.includes(4))
  if (poseOnly || !dominant) {
    let overlap = 0
    for (const view of views) {
      const prev = previous.views.find(v=>v.side===view.side)
      if (!prev) continue
      for (let i=0;i<9;i++) {
        if (view.uncertain.includes(i) || prev.uncertain.includes(i)) continue
        if (label(hsv(view.samples[i]))!==label(hsv(prev.samples[i]))) return
        overlap++
      }
    }
    if (overlap<(dominant ? 2 : 6)) return
  }
  const {orientation,center,size,focal} = pose
  return {orientation,center,size,focal,lens,views,tracked:true,poseOnly}
}

// One grayscale frame stays in the worker. A missed fit, a discontinuity
// or a periodic refresh sends the current frame through full detection.
export class VisionTracker {
  constructor(cv) {
    this.cv = cv
    this.age = 0
  }

  clear() {
    this.previous?.gray.delete()
    this.previous = null
    this.age = 0
  }

  detect(image,now=performance.now()) {
    const {cv,previous} = this
    const rgba = cv.matFromImageData(image)
    const gray = new cv.Mat()
    let result, focal, held = 0
    try {
      cv.cvtColor(rgba,gray,cv.COLOR_RGBA2GRAY)
      // The first full solve may take longer than subsequent motion
      // updates. Allow one slower startup frame without repeating it.
      if (previous && previous.lens.width===image.width && previous.lens.height===image.height &&
          now>=previous.time && now-previous.time<=(previous.acquired ? 700 : 380)) {
        focal = previous.lens.focal
        const points = features(previous)
        if (unchanged(previous,gray,points)) held = previous.held+1
        let lens = held ? previous.lens : track(cv,previous,gray,points,now)
        if (lens) {
          if (held<4) lens = refine(cv,image,lens,previous.views.map(v=>v.side))
          result = follow(previous,image,lens)
          // Once a whole row is gone, the other plane coming into view
          // constrains depth much better than the remaining strip alone.
          if (result?.views.some(v=>v.clipped.length>=3) &&
              result.views.some(v=>!previous.views.some(p=>p.side===v.side))) {
            const joint = refine(cv,image,lens,result.views.map(v=>v.side))
            if (joint!==lens) result = follow(previous,image,joint) || result
          }
        }
      }
      if (!result || (this.age>=45 && result.views.length<3 && !result.views.some(v=>v.clipped.length) &&
          result.center.every(c=>Math.abs(c)<.34))) {
        const found = acquire(cv,image,focal)
        // Never trade a consistent track for a weaker periodic detection.
        if (!result || (found.views?.length>result.views.length &&
            Math.hypot(...found.center.map((n,i)=>n-result.center[i]))<.08*result.size &&
            Math.abs(Math.log(found.size/result.size))<.06)) result = found
        this.age = 0
      }
      if (!held) this.age++
      return result
    } finally {
      rgba.delete()
      const keep = held && result?.tracked
      let velocity
      if (result?.tracked && !held && now>previous.time) {
        const current = cameraPoint(result.lens,[0,0,0])
        const prior = cameraPoint(previous.lens,[0,0,0])
        velocity = current.map((x,i)=>(x-prior[i])/(now-previous.time))
      }
      this.previous = result?.views ? {velocity,acquired:!result.tracked,gray:keep ? previous.gray : gray,
        lens:result.lens,views:result.views,time:now,held:keep ? held : 0} : null
      if (!keep) previous?.gray.delete()
      if (keep || !this.previous) gray.delete()
    }
  }
}
