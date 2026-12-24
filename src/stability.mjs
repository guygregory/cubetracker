import {clamp, distance, interpolate} from './geometry.mjs'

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
function weight(error,dt,change=0) {
  if (error<=1) return 0
  const tau = 22+158/(1+(error/5)**2)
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
    const jump = change>1 || (change>.45 && this.step<.16)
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
    const {orientation,size,focal} = sample
    if (!this.pose || jump) return this.pose = {orientation,size,focal}
    const dt = clamp(elapsed,1,130)
    const angle = pose => distance(pose.orientation,orientation)/.013
    const scale = pose => Math.abs(Math.log(size/pose.size))/.0045
    this.pose = {
      orientation:interpolate(this.pose.orientation,orientation,weight(angle(this.pose),dt,angle(previous))),
      size:this.pose.size+(size-this.pose.size)*weight(scale(this.pose),dt,scale(previous)),
      focal
    }
    return this.pose
  }
}

// The detector can pick a different leading face or top corner on every
// frame. Index each guide in the physical face's own row and column order
// before blending, so a switch never interpolates across the cube.
const vertexOrders = new Map()
let order = Array.from({length:16},(_,i)=>i)
for (const corner of [0,2,8,6]) {
  vertexOrders.set(corner,order)
  order = order.map((_,i)=>order[3-Math.floor(i/4)+4*(i%4)])
}

export class GuideFilter {
  constructor() { this.faces = new Map() }
  clear() { this.faces.clear() }

  update(parts,now) {
    const current = new Set(parts.map(v=>v.slot))
    const overlap = parts.some(v=>this.faces.has(v.slot))
    let moved = !overlap
    for (const {slot,inverse,vertices,canonical} of parts) {
      const ordered = vertexOrders.get(inverse[0]).map(i=>vertices[i])
      let guide = this.faces.get(slot)
      if (!guide) {
        guide = {since:now,vertices:ordered,at:now,warnings:new Map()}
        this.faces.set(slot,guide)
      }
      const dt = clamp(now-guide.at,1,130)
      const error = Math.max(...ordered.map(([x,y],i)=>
        Math.hypot(x-guide.vertices[i][0],y-guide.vertices[i][1])))
      if (error>14) moved = true
      const blend = error>18 ? 1 : weight(error/.95,dt)
      guide.vertices = ordered.map((p,i)=>p.map((v,k)=>{
        const prior = guide.vertices[i][k]
        return prior+(v-prior)*blend
      }))
      guide.at = now
      guide.visible ||= !overlap || now-guide.since>=65
      guide.bad = []
      canonical.forEach((cell,i)=>{
        let mark = guide.warnings.get(i)
        if (cell==='?') {
          if (!mark) guide.warnings.set(i,mark={since:now})
          mark.last = now
          mark.visible ||= now-mark.since>=95
        } else if (mark && now-mark.last>135) {
          guide.warnings.delete(i)
          return
        }
        if (mark?.visible) guide.bad.push(i)
      })
    }
    for (const [slot,guide] of this.faces) {
      if (!current.has(slot) && (moved || !guide.visible || now-guide.at>155)) this.faces.delete(slot)
    }
    return [...this.faces.values()].filter(g=>g.visible)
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
