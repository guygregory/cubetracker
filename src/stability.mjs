import {apply, cameraPoint, clamp, corners, distance, dot, facePoint, frames, interpolate, multiply, rotationMatrix} from './geometry.mjs'

// A new orientation, a large change of scale, or a different object in the
// guide must persist before it can affect *either* the display or the scan.
function separation(a,b) {
  // A shift of a whole column is suspicious even for a distant cube.
  const shift = Math.hypot(a.center[0]-b.center[0],a.center[1]-b.center[1])
  return Math.max(distance(a.orientation,b.orientation)/.33,
    Math.abs(Math.log(a.size/b.size))/.18,
    shift/clamp(.23*Math.min(a.size,b.size),.06,.14))
}

// Damp small fluctuations strongly and follow sustained motion promptly.
// Use time rather than frame count so slow and fast cameras behave alike.
function weight(error,dt,change=0,tracked=false) {
  if (error<=1) return 0
  const tau = tracked ? 12+145/(1+(error/3)**2) : 22+158/(1+(error/5)**2)
  // If the raw samples cross back and forth over the displayed value,
  // their separation is larger than the remaining error. Reduce the gain.
  const gain = clamp(2-change/error,.08,1)
  return (1-Math.exp(-dt/tau))*(1-1/error)*gain
}

export class MotionFilter {
  clear() {
    this.sample = this.pending = this.pose = null
  }

  update(sample,now) {
    const previous = this.sample
    const elapsed = now-this.at
    const change = previous ? separation(sample,previous) : Infinity
    // Require stronger evidence to start moving than to keep moving.
    const jump = sample.tracked ? change>1.6 : change>1 || (change>.45 && this.step<.16)
    if (jump) {
      if (!this.pending || now-this.pending.last>1000 ||
          separation(sample,this.pending.sample)>=Math.min(change,1)) {
        this.pending = {since:now,last:now,sample}
        return
      }
      this.pending.last = now
      this.pending.sample = sample
      if (now-this.pending.since<60) return
    }
    this.pending = null
    this.step = previous ? change : 0
    this.sample = sample
    this.at = now
    const {orientation,size,focal,tracked} = sample
    if (!this.pose || jump) return this.pose = {orientation,size,focal,tracked}
    const dt = clamp(elapsed,1,130)
    const angle = pose => distance(pose.orientation,orientation)/.013
    const scale = pose => Math.abs(Math.log(size/pose.size))/.0045
    // Keep subpixel lens noise from forcing a redraw of a steady cube.
    const focus = focal-this.pose.focal
    this.pose = {
      orientation:interpolate(this.pose.orientation,orientation,weight(angle(this.pose),dt,angle(previous),tracked)),
      size:this.pose.size+(size-this.pose.size)*weight(scale(this.pose),dt,scale(previous),tracked),
      focal:this.pose.focal+(Math.abs(focus)<.002 ? 0 : focus*(1-Math.exp(-dt/90))),tracked
    }
    return this.pose
  }
}

// Smooth a single camera in the cube's own coordinate system. Even when
// the leading face changes or a new side appears, the 3x3 grids are always
// projections of adjacent unit squares with exactly the same shared edge.
export class GuideFilter {
  constructor() { this.faces = new Map() }
  clear() {
    this.faces.clear()
    this.lens = null
  }

  update({parts,rotation,correction,tracked},lens,now) {
    const current = new Set(parts.map(v=>v.slot))
    const overlap = parts.some(v=>this.faces.has(v.slot))
    const next = {...lens,basis:multiply(lens.basis,rotationMatrix(rotation))}
    const prior = this.lens
    let error = Infinity
    if (prior && overlap && prior.width===lens.width && prior.height===lens.height) {
      error = 0
      for (const {slot} of parts) for (const point of corners[slot]) {
        const [x,y] = cameraPoint(next,point), [u,v] = cameraPoint(prior,point)
        error = Math.max(error,Math.hypot(x-u,y-v))
      }
    }
    const blend = error>18 ? 1 : weight(error/.95,clamp(now-this.at,1,130),0,tracked)
    this.lens = blend===1 ? next : {...next,
      basis:interpolate(prior.basis,next.basis,blend),
      focal:prior.focal+blend*(next.focal-prior.focal),
      origin:next.origin.map((v,i)=>prior.origin[i]+blend*(v-prior.origin[i]))
    }
    this.at = now
    for (const {slot,canonical} of parts) {
      let guide = this.faces.get(slot)
      if (!guide) {
        guide = {since:now,warnings:new Map()}
        this.faces.set(slot,guide)
      }
      guide.at = now
      guide.visible ||= !overlap || now-guide.since>=65
      guide.bad = []
      guide.checking = null
      canonical.forEach((cell,i)=>{
        let mark = guide.warnings.get(i)
        const checking = slot===correction?.slot && i===correction.tile
        if (cell==='?' || checking) {
          if (!mark) guide.warnings.set(i,mark={since:now})
          mark.last = now
          mark.checking = checking
          mark.visible ||= now-mark.since>=95
        } else if (mark && now-mark.last>135) {
          guide.warnings.delete(i)
          return
        }
        if (mark?.visible) {
          if (mark.checking) guide.checking = i
          else guide.bad.push(i)
        }
      })
    }
    const [x,y,z] = this.lens.origin
    const visible = []
    for (const [slot,guide] of this.faces) {
      if (!current.has(slot) && (error>14 || !guide.visible || now-guide.at>155)) {
        this.faces.delete(slot)
        continue
      }
      if (!guide.visible || dot(apply(this.lens.basis,frames[slot][0]),[-x,-y,z])<=.5) continue
      const vertices = Array.from({length:16},(_,i)=>
        cameraPoint(this.lens,facePoint(slot,i%4/3-.5,Math.floor(i/4)/3-.5)))
      visible.push({vertices,bad:guide.bad,checking:guide.checking})
    }
    return visible
  }
}

// Do not announce every change in the vision worker's confidence.
export class StableText {
  constructor() { this.reset() }
  reset(value='') {
    this.value = this.candidate = value
  }
  update(text,now,delay) {
    if (text!==this.candidate) {
      this.candidate = text
      this.since = now
    }
    if (now-this.since>=delay) this.value = text
    return this.value
  }
}
