import {faces, scanOrder, pose, project, opposite, top, valid, layouts, Tracker, face, rotate} from './model.mjs'
import {identity, apply, distance, dot, frames, multiply, rotate as axisRotation, rotationMatrix} from './geometry.mjs'
import {label, classify} from './colors.mjs'

const positions = layouts.map(l => ({...l,matrix:rotationMatrix(l.rotation)}))
const oppositeSlot = {F:'B',B:'F',R:'L',L:'R',U:'D',D:'U'}
const reindex = (grid,indices) => indices.map(i=>grid[i])
const readable = part => !part.bad.length

// A square-on face seen without an adjoining edge has four possible rolls.
// Only accept a correction if there is exactly one legal 54-sticker result.
// Never swap centers, invent colors or rotate a measured pair independently.
function alignIsolated(readings,isolated) {
  const choices = readings.map(({f,grid})=>{
    const choices = new Map([[grid,0]])
    if (isolated.has(f)) for (let i=1;i<=3;i++) {
      const rotated = rotate([...grid],i).join('')
      if (!choices.has(rotated)) choices.set(rotated,i)
    }
    return choices
  })
  const matches = []
  function visit(i,state,rolls) {
    if (matches.length>1) return
    if (i===faces.length) {
      if (valid(state)) matches.push({state,rolls})
      return
    }
    for (const [grid,turns] of choices[i]) visit(i+1,state+grid,[...rolls,turns])
  }
  visit(0,'',[])
  if (matches.length===1) return matches[0]
}

export class Session {
  constructor() {
    this.scans = {}
    this.names = {}
    this.current = 'F'
    this.rotation = ''
    this.orientation = identity
    this.review = []
    this.pending = {}
    this.partial = {}
    this.isolated = new Set()
    this.tracker = null
    this.ask = null
  }

  get count() { return Object.keys(this.scans).length }
  get live() { return !!this.tracker && !this.review.length }
  get refs() { return Object.fromEntries(Object.entries(this.scans).map(([f,s]) => [f,s[4]])) }
  get stickers() {
    if (this.tracker) return [...this.tracker.view.state].map(f => this.names[f])
    return faces.flatMap(f=>this.scans[f]?.map(label) ||
      this.partial[f]?.samples.map(s=>s ? label(s) : 'blank') || Array(9).fill('blank'))
  }

  instruction(mirrored) {
    if (this.review.length) {
      const f = this.review[0]
      return `Show the ${this.names[f]} center with ${this.names[top[f]]} on top. Hold all layers still.`
    }
    if (this.ask) return `Show the ${this.names[this.ask]} center with ${this.names[top[this.ask]]} on top to check the last turn.`
    if (this.live) return 'Turn one layer at a time. Keep two faces visible when you can.'
    if (!this.count) return 'Show one, two or three faces. Keep the layers still.'
    if (this.count===5) {
      const last = faces.find(f=>!this.names[f])
      return `Show the ${opposite[this.names[oppositeSlot[last]]]} center with a neighboring face in view.`
    }
    if (this.count===4 && !this.names.U && !this.names.D)
      return 'Tilt the top toward the camera. Keep the front in view.'
    if (this.count<4 && this.names[this.current] && !this.names.U && !this.names.D && !this.names.L) {
      const direction = mirrored ? 'right' : 'left'
      return `Move the ${this.names[this.current]} center ${direction} in the preview. Keep the same face on top.`
    }
    const known = faces.find(f => !this.names[f] && this.names[oppositeSlot[f]])
    return known ? `Turn the cube to show the ${opposite[this.names[oppositeSlot[known]]]} center and a neighbor.`
      : 'Turn the whole cube to show a new center next to a scanned face.'
  }

  display(rear) { return project(this.stickers,this.rotation,rear) }

  // Pose is allowed to change on every camera frame. No saved sticker is
  // changed here. Two known centers determine a unique rigid orientation.
  locate(views,basis=identity) {
    const refs = this.refs
    const readings = views.map(v => {
      let bad = v.uncertain || []
      let cells = v.samples.map(label)
      let name = cells[4]
      if (this.live) {
        const result = classify(v.samples,refs)
        bad = [...new Set([...bad,...result.uncertain])]
        cells = [...result.grid]
        name = this.names[cells[4]]
      }
      for (const i of bad) cells[i]='?'
      return {...v,bad,cells,name}
    })
    const sensed = readings.filter(v => !v.bad.includes(4))
    if (!sensed.length) return null

    const known = Object.fromEntries(Object.entries(this.names).map(([f,n])=>[n,f]))
    const next = scanOrder.find(f => !this.names[f])
    const main = sensed[0]
    let best
    for (const position of positions) {
      const {mapping,matrix,rotation} = position
      const slots = {...this.names}
      const parts = []
      let cost = 0
      for (const view of sensed) {
        const {slot,inverse} = mapping[view.side]
        const {name,cells} = view
        const pair = slots[oppositeSlot[slot]]
        if ((slots[slot] && slots[slot]!==name) || (pair && pair!==opposite[name]) ||
            Object.entries(slots).some(([f,n]) => (n===name && f!==slot) ||
              (n===opposite[name] && f!==oppositeSlot[slot]))) break
        slots[slot]=name
        const canonical = reindex(cells,inverse)
        const stored = this.tracker ? [...face(this.tracker.view.state,slot)] : this.scans[slot]?.map(label)
        if (stored && !this.review.length) {
          const mismatches = canonical.filter((c,i)=>c!=='?' && c!==stored[i]).length
          cost += mismatches*(this.live ? .35 : 1.3)
        }
        parts.push({...view,slot,inverse,canonical,ordered:reindex(view.samples,inverse)})
      }
      if (parts.length!==sensed.length) continue
      const orientation = multiply(basis,matrix)
      cost += distance(orientation,this.orientation)
      if (!this.count && !this.following) cost += 10*distance(matrix,identity)
      else if (this.count && sensed.length===1 && main.side==='F') {
        const slot = parts[0].slot
        if (this.review[0]===slot || this.ask===slot) cost += 8*distance(matrix,rotationMatrix(pose[slot]))
        else if (!known[main.name]) {
          // A direct jump between square-on faces has no shared edge.
          // Use the guided order only as a tiebreaker after center constraints.
          if (slot!==next) cost += .6
          cost += .4*distance(matrix,rotationMatrix(pose[slot]))
          if (this.link?.[main.name]===slot) cost -= 2
        }
      }
      if (!best || cost<best.cost) best = {cost,parts,orientation,rotation}
    }
    if (!best) return null
    // With two known centers, a third face has a unique location even
    // when its center is covered. Its hidden cells remain wildcards.
    if (sensed.length===2) {
      const {mapping} = positions.find(p=>p.rotation===best.rotation)
      for (const view of readings.filter(v=>v.bad.includes(4))) {
        const {slot,inverse} = mapping[view.side]
        best.parts.push({...view,slot,inverse,name:this.names[slot],
          canonical:reindex(view.cells,inverse),ordered:reindex(view.samples,inverse)})
      }
    }
    return best
  }

  // A rejected reading must not change the reference pose for the next
  // frame or teach the scanner a new relationship between centers.
  follow({orientation,rotation,parts}) {
    this.following = true
    this.orientation = orientation
    this.rotation = rotation
    if (parts.length>1 && parts.some(p=>p.name && this.names[p.slot]===p.name)) {
      this.link = Object.fromEntries(parts.filter(p=>p.name).map(p=>[p.name,p.slot]))
    }
  }

  observe(samples) {
    const frame = this.locate([{side:'F',samples}])
    return frame ? this.accept(frame) : {wrongFace:true}
  }

  accept(frame) {
    this.follow(frame)
    const {parts,rotation} = frame
    this.current = parts[0].slot
    if (this.live) {
      const usable = parts.filter(v=>v.bad.length<=2)
      if (!usable.length) return {uncertain:parts[0].bad}
      const joint = parts.length>1 ? {
        grids:new Map(usable.map(v=>[v.slot,v.canonical.join('')])),rotation
      } : null
      const result = this.tracker.observe(usable[0].cells.join(''),joint)
      this.ask = result.ask
      if (result.recover) {
        this.review = [...scanOrder]
        this.rotation = this.tracker.rotation
      }
      return result
    }

    if (this.review.length) {
      if (!parts.some(v=>v.slot===this.review[0] && readable(v))) return {wrongFace:true}
      for (const v of parts.filter(readable)) {
        if (!this.review.includes(v.slot)) continue
        this.pending[v.slot] = v.ordered
        this.review = this.review.filter(f=>f!==v.slot)
      }
      if (this.review.length && this.tracker) return {}
      return this.validate()
    }

    let added = 0
    for (const v of parts) {
      if (this.scans[v.slot]) continue
      // Merge clear patches across overlapping views. Count a face only
      // when the center and all eight surrounding tiles have been seen.
      for (const [f,p] of Object.entries(this.partial)) {
        if (v.name && f!==v.slot && p.name===v.name) delete this.partial[f]
      }
      let partial = this.partial[v.slot]
      if (!partial || (partial.name && v.name && partial.name!==v.name) || partial.samples.some((s,i)=>
        s && v.canonical[i]!=='?' && label(s)!==v.canonical[i])) {
        partial = this.partial[v.slot] = {name:v.name,samples:Array(9).fill(null)}
      }
      if (v.name) partial.name = v.name
      v.ordered.forEach((s,i) => {
        if (v.canonical[i]!=='?') partial.samples[i]=s
      })
      if (!partial.samples.every(Boolean)) continue
      if (this.count && parts.length===1) this.isolated.add(v.slot)
      this.scans[v.slot] = partial.samples
      this.names[v.slot] = partial.name
      delete this.partial[v.slot]
      added++
    }
    if (!added) return {duplicate:true}
    return this.count===6 ? this.validate() : {added}
  }

  validate() {
    // Stage all rechecks separately. Only a fully legal position replaces
    // the confirmed cube, even when a recheck takes several views.
    const scans = {...this.scans,...this.pending}
    const refs = Object.fromEntries(faces.map(f=>[f,scans[f][4]]))
    const readings = faces.map(f=>({f,...classify(scans[f],refs)}))
    let state = readings.map(r=>r.grid).join('')
    const clear = readings.every(r=>!r.uncertain.length)
    if (!this.tracker && clear && !valid(state) && this.isolated.size &&
        faces.every(f=>state.split(f).length===10)) {
      const solution = alignIsolated(readings,this.isolated)
      if (solution) {
        state = solution.state
        faces.forEach((f,i)=>{ scans[f]=rotate(scans[f],solution.rolls[i]) })
        const roll = solution.rolls[faces.indexOf(this.current)]
        const correction = axisRotation(frames[this.current][0],-roll*Math.PI/2)
        this.orientation = multiply(this.orientation,correction)
        const aligned = multiply(rotationMatrix(this.rotation),correction)
        this.rotation = positions.find(p=>distance(aligned,p.matrix)<.001).rotation
      }
    }
    if (clear && valid(state)) {
      this.review = []
      this.pending = {}
      this.scans = scans
      this.tracker = new Tracker(state,this.rotation)
      this.ask = null
      return {started:true}
    }
    if (this.review.length) return {}
    const excess = faces.filter(f=>state.split(f).length>10)
    for (const r of readings) {
      r.score += 100*r.uncertain.length + 5*[...r.grid].filter(f=>excess.includes(f)).length
    }
    this.review = readings.sort((a,b)=>b.score-a.score).map(r=>r.f)
    return {invalid:true}
  }
}

// Scan each face on its own clock. A third face entering and leaving at
// the edge of the cube must not prevent two steady faces being captured.
// During a turn all visible grids must agree at the same instant.
export class SteadyViews {
  constructor() { this.pending = new Map() }

  clear() {
    this.pending.clear()
    this.joint = null
  }

  // During a twist the two neighboring grids break into strips. The only
  // intact grid may be on the moving layer. If its normal is still at the
  // same oblique angle, that rotation is poor evidence for a body roll.
  rotatingLayer(frame,now) {
    if (frame.parts.length!==1 || !this.joint || now-this.joint.at>500) return false
    const axis = frames[frame.parts[0].slot][0]
    const prior = apply(this.joint.orientation,axis)
    const normal = apply(frame.orientation,axis)
    return normal[2]<.92 && dot(normal,prior)>.98 &&
      distance(frame.orientation,this.joint.orientation)>.18
  }

  select(frame,now,live) {
    // Only remember multi-face observations that passed the motion check.
    if (live && frame.parts.length>1) this.joint = {orientation:frame.orientation,at:now}
    const stable = []
    for (const part of frame.parts) {
      const key = part.slot
      const signature = part.canonical.join('/')
      const prior = this.pending.get(key)
      if (!prior || now-prior.last>1000 || prior.signature!==signature || prior.live!==live) {
        this.pending.set(key,{signature,live,since:now,last:now})
        continue
      }
      prior.last = now
      if (now-prior.since>=(live ? 145 : 270)) stable.push(part)
    }
    for (const [key,entry] of this.pending) {
      if (now-entry.last>220) this.pending.delete(key)
    }
    if (!stable.length || (live && stable.length!==frame.parts.length)) return
    const key = stable.map(v=>v.slot+v.canonical.join('/')).sort().join('|')
    return {...frame,parts:stable,key:frame.rotation+':'+key}
  }
}
