import {faces, scanOrder, pose, project, opposite, top, valid, layouts, Tracker, face, rotate} from './model.mjs'
import {identity, apply, distance, dot, frames, multiply, rotate as axisRotation, rotationMatrix} from './geometry.mjs'
import {label, classify} from './colors.mjs'
import {inferCube} from './rules.mjs'

const positions = layouts.map(l => ({...l,matrix:rotationMatrix(l.rotation)}))
const oppositeSlot = {F:'B',B:'F',R:'L',L:'R',U:'D',D:'U'}
const reindex = (grid,indices) => indices.map(i=>grid[i])
const readable = part => !part.bad.length
const offset = f => 9*faces.indexOf(f)
const labels = samples => samples.map(s=>s && label(s))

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
    this.samples = Array(54).fill(null)
    this.observed = Array(54).fill(null)
    this.placements = new Map()
    this.recheckNames = {}
    this.isolated = new Set()
    this.joined = new Set()
    this.tracker = null
    this.ask = null
  }

  get count() { return Object.keys(this.scans).length }
  get hasScan() { return !!this.proof }
  get live() { return !!this.tracker && !this.review.length }
  get refs() { return Object.fromEntries(Object.entries(this.scans).map(([f,s]) => [f,s[4]])) }
  get stickers() {
    if (this.tracker) return [...this.tracker.view.state].map(f => this.names[f])
    return this.proof?.stickers || Array(54).fill('blank')
  }
  get inferred() {
    if (this.tracker || !this.proof) return []
    return this.proof.stickers.map((c,i)=>c!=='blank' && !this.observed[i])
  }
  get centers() { return this.proof?.centers || this.names }

  // Stage every visible plane together. A prediction is never a sample,
  // and even a clear reading cannot overwrite a scanned face in passing.
  stage(parts,base=this.samples) {
    const next = base.slice()
    for (const part of parts) {
      const start = offset(part.slot)
      const replace = this.review.includes(part.slot) && readable(part)
      for (let i=0;i<9;i++) {
        const c = part.canonical[i]
        if (c==='?') continue
        if (next[start+i] && !replace) {
          if (label(next[start+i])!==c) return
          continue
        }
        next[start+i] = part.ordered[i]
      }
    }
    return next
  }

  // A lone face can have several possible locations and rolls. Rank by
  // camera continuity, then discard placements with no legal completion.
  fits(parts) {
    if (!this.proof && parts.length===1) return true
    const key = parts.map(p=>p.slot+p.canonical.join('/')).join('|')
    if (this.placements.has(key)) return this.placements.get(key)
    let ok = true
    if (this.proof && !this.review.length) {
      ok = parts.every(p=>p.canonical.every((c,i)=>c==='?' || this.proof.allows(offset(p.slot)+i,c)))
    }
    if (ok) {
      const staged = this.stage(parts)
      ok = !!staged && !!inferCube(labels(staged),true)
    }
    if (this.placements.size>=64) this.placements.clear()
    this.placements.set(key,ok)
    return ok
  }

  instruction(mirrored) {
    if (this.review.length) {
      const f = this.review[0]
      if (!this.tracker && this.count<6) {
        const name = this.names[f] || this.recheckNames[f]
        return `Show the ${name} center again with a neighboring face.`
      }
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
    const known = faces.find(f => !this.names[f] && this.centers[f])
    return known ? `Turn the cube to show the ${this.centers[known]} center and a neighbor.`
      : 'Turn the whole cube to show a new center next to a scanned face.'
  }

  display(rear) { return project(this.stickers,this.rotation,rear) }

  // Pose is allowed to change on every camera frame. No saved sticker is
  // changed here. Two known centers determine a unique rigid orientation.
  locate(views,basis=identity) {
    const candidates = this.candidates(views,basis)
    if (this.tracker || this.count===6) return candidates[0] || null
    const compatible = candidates.find(p=>this.fits(p.parts))
    if (compatible) return compatible
    // A new pair may contradict even the center placement of a lone
    // face. Keep the original camera readings for a settled recheck.
    const fallback = candidates[0] || (this.isolated.size && !this.review.length &&
      this.candidates(views,basis,true)[0])
    return fallback ? {...fallback,conflict:true,views,basis} : null
  }

  candidates(views,basis,relax=false) {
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
    if (!sensed.length) return []

    const fixed = {...this.names}
    if (relax) for (const f of this.isolated) delete fixed[f]
    const known = Object.fromEntries(Object.entries(this.names).map(([f,n])=>[n,f]))
    const next = scanOrder.find(f => !this.names[f])
    const main = sensed[0]
    const candidates = []
    for (const position of positions) {
      const {mapping,matrix,rotation} = position
      const slots = {...fixed}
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
        if (relax && known[name] && known[name]!==slot) cost += 2
        const canonical = reindex(cells,inverse)
        const stored = this.tracker ? [...face(this.tracker.view.state,slot)] : this.scans[slot]?.map(label)
        if (stored && !this.review.length && (!relax || this.names[slot]===name)) {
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
      // During scanning a shared edge fixes the relative grids even if
      // only one center is clear. The readable tiles constrain placement,
      // while each masked center stays out of the evidence. During a
      // layer turn require two centers to establish the body orientation.
      if (sensed.length>=2 || (!this.tracker && this.count<6)) {
        for (const view of readings.filter(v=>v.bad.includes(4))) {
          const {slot,inverse} = mapping[view.side]
          parts.push({...view,slot,inverse,name:this.centers[slot],
            canonical:reindex(view.cells,inverse),ordered:reindex(view.samples,inverse)})
        }
      }
      candidates.push({cost,parts,orientation,rotation})
    }
    return candidates.sort((a,b)=>a.cost-b.cost)
  }

  // A lone square has no shared edge to establish its roll or which way
  // the user turned the body. On a settled contradiction, try moving
  // those *whole* grids before asking for another reading. Never split
  // a measured pair, change a color, or accept an impossible intermediate.
  rearrange({views,basis}) {
    const base = this.samples.slice()
    const loose = [...this.isolated].map(f=>{
      const samples = face(base,f)
      base.fill(null,offset(f),offset(f)+9)
      const turns = new Map()
      for (let i=0;i<4;i++) {
        const grid = rotate(samples,i)
        turns.set(labels(grid).join('/'),grid)
      }
      return {f,name:this.names[f],turns:[...turns.values()]}
    })
    function place(samples,remaining,placed) {
      if (!remaining.length) return {samples,placed}
      const [{f,name,turns},...rest] = remaining
      const same = faces.find(s=>samples[offset(s)+4] && label(samples[offset(s)+4])===name)
      const slots = same ? [same] : [f,...faces.filter(s=>s!==f)]
      for (const slot of slots) {
        const start = offset(slot)
        if (!same && samples[start+4]) continue
        for (const grid of turns) {
          if (grid.some((c,i)=>samples[start+i] && label(samples[start+i])!==label(c))) continue
          const next = samples.slice()
          next.splice(start,9,...grid)
          if (!inferCube(labels(next),true)) continue
          const result = place(next,rest,[...placed,slot])
          if (result) return result
        }
      }
    }
    for (const frame of this.candidates(views,basis,true)) {
      const staged = this.stage(frame.parts,base)
      if (!staged || !inferCube(labels(staged),true)) continue
      const result = place(staged,loose,[])
      if (result) return {...result,frame}
    }
  }

  // A rejected reading must not change the reference pose for the next
  // frame or teach the scanner a new relationship between centers.
  follow({orientation,rotation,parts,conflict}) {
    if (conflict) return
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
    const {parts,rotation} = frame
    if (!this.tracker && this.count<6) return this.scan(frame)
    this.follow(frame)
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
  }

  scan(frame) {
    const before = this.count
    const reviewing = this.review.length
    const repair = frame.conflict && this.isolated.size && !this.review.length && this.rearrange(frame)
    if (frame.conflict && !repair) return this.recheck(frame.parts)
    if (repair) frame = repair.frame
    const {parts} = frame
    const staged = repair ? repair.samples : this.stage(parts)
    const observed = staged && labels(staged)
    const proof = observed && inferCube(observed)
    if (!proof) return this.recheck(parts)
    if (repair) {
      this.scans = {}
      this.names = {}
      this.link = null
      this.isolated = new Set(repair.placed)
    }
    this.follow(frame)
    this.current = parts[0].slot
    this.samples = staged
    this.observed = observed
    this.proof = proof
    this.placements.clear()
    for (const part of parts) {
      if (!before || parts.length>1) {
        this.joined.add(part.slot)
        this.isolated.delete(part.slot)
      }
      if (readable(part)) this.review = this.review.filter(slot=>slot!==part.slot)
    }
    for (const f of faces) {
      const samples = face(staged,f)
      if (samples.some(s=>!s)) continue
      if (before && !this.joined.has(f) && !this.scans[f] && parts[0].slot===f) this.isolated.add(f)
      this.scans[f] = samples
      this.names[f] = label(samples[4])
    }
    if (this.count===6) {
      this.review = []
      return this.validate()
    }
    const added = this.count-before
    if (added) return {added}
    if (this.review.length<reviewing) return {rechecked:true}
    if (parts.some(p=>p.bad.length)) return {uncertain:parts[0].bad}
    return {duplicate:true}
  }

  recheck(parts) {
    if (!this.proof) return {conflict:true}
    // Nothing from the rejected view reaches the replica. A direct
    // disagreement requests a fresh, complete reading of the same face.
    // With an unseen face, test which earlier face could explain the clash.
    const changed = parts.filter(p=>p.name && this.scans[p.slot] &&
      p.canonical.some((c,i)=>c!=='?' && c!==this.observed[offset(p.slot)+i]))
    const queue = changed.map(p=>p.slot)
    const staged = this.stage(parts)
    if (!queue.length && staged) {
      const proposed = labels(staged)
      for (const f of Object.keys(this.scans)) {
        const copy = proposed.slice()
        for (let i=0;i<9;i++) if (i!==4) copy[offset(f)+i] = null
        if (inferCube(copy,true)) queue.push(f)
      }
    }
    for (const p of parts) if (p.name && !this.scans[p.slot]) {
      this.recheckNames[p.slot] = p.name
      queue.push(p.slot)
    }
    this.review = [...new Set([...this.review,...queue])]
    this.placements.clear()
    return {conflict:true}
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
      const conflict = !!frame.conflict
      if (!prior || now-prior.last>1000 || prior.signature!==signature || prior.live!==live ||
          prior.conflict!==conflict) {
        this.pending.set(key,{signature,live,conflict,since:now,last:now})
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
