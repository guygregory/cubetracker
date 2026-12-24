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
const centerSupport = parts => parts.filter(p=>!(p.bad || p.uncertain || []).includes(4)).length>1 ? 6 : 7
const rolls = [0,1,2,3].map(turn=>rotate([0,1,2,3,4,5,6,7,8],turn))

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
    this.check = null
    this.deferred = null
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
  stage(parts,base=this.samples,omit=-1) {
    const next = base.slice()
    for (const part of parts) {
      const start = offset(part.slot)
      const replace = omit<0 && this.review.includes(part.slot) && readable(part)
      for (let i=0;i<9;i++) {
        const c = part.canonical[i]
        if (c==='?') continue
        if (next[start+i]) {
          if (label(next[start+i])===c) continue
          if (!replace && start+i!==omit) return
        }
        next[start+i] = part.ordered[i]
      }
    }
    return next
  }

  // A lone face can have several possible locations and rolls. Rank by
  // camera continuity, then discard placements with no legal completion.
  fits(parts,omit=-1) {
    if (!this.proof && parts.length===1) return true
    const key = omit+':'+parts.map(p=>p.slot+p.canonical.join('/')).join('|')
    if (this.placements.has(key)) return this.placements.get(key)
    let ok = true
    if (omit<0 && this.proof && !this.review.length) {
      ok = parts.every(p=>p.canonical.every((c,i)=>c==='?' || this.proof.allows(offset(p.slot)+i,c)))
    }
    if (ok) {
      const staged = this.stage(parts,this.samples,omit)
      ok = !!staged && !!inferCube(labels(staged),true)
    }
    if (this.placements.size>=64) this.placements.clear()
    this.placements.set(key,ok)
    return ok
  }

  // A re-read can disagree with one measured sticker while the rest of
  // the grid still identifies the face and its roll. Only relax that one
  // sample. All the other old and new readings must fit a physical cube.
  correction({parts},center) {
    let change
    for (const {slot,canonical} of parts) {
      let matches = 0
      for (const [i,color] of canonical.entries()) {
        const index = offset(slot)+i
        const saved = this.observed[index]
        if (!saved || color==='?') continue
        if (saved===color) { matches++; continue }
        if (change || (i===4 && slot!==center)) return
        change = {index,color,slot,tile:i}
      }
      if (change?.slot===slot && matches<(center ? centerSupport(parts) : 4)) return
    }
    if (center && change?.index!==offset(center)+4) return
    if (change && this.fits(parts,change.index)) return change
  }

  // A misread center can make the same pattern look like a new face.
  // Require a strong match around it and keep anchored opposites fixed.
  // For an isolated face, compare all four rolls because its estimated
  // location may also depend on the incorrect sticker.
  *disputes(views,loose=false) {
    const measured = faces.filter(f=>this.observed[offset(f)+4])
    for (const view of views) {
      if (view.uncertain?.includes(4)) continue
      const cells = view.samples.map(label)
      const owner = measured.find(f=>this.observed[offset(f)+4]===cells[4])
      if (owner && !loose) continue
      const required = owner ? 4 : centerSupport(views)
      for (const i of view.uncertain || []) cells[i]='?'
      for (const f of owner ? [owner] : measured) {
        if (loose && !this.isolated.has(f)) continue
        if (!owner && !loose && measured.includes(oppositeSlot[f])) continue
        const saved = face(this.observed,f)
        for (const order of rolls) {
          let i = -1, matches = 0
          for (const [j,color] of cells.entries()) {
            const prior = saved[order[j]]
            if (!prior || color==='?') continue
            if (prior===color) matches++
            else if (i<0) i=j
            else { i=-1; break }
          }
          if (i<0 || matches<required) continue
          yield {f,index:offset(f)+order[i],side:view.side,i,color:cells[i],sample:view.samples[i]}
          if (!owner) break
        }
      }
    }
  }

  instruction(mirrored) {
    if (this.review.length) {
      const f = this.review[0]
      if (!this.tracker && this.count<6) {
        const name = this.observed[offset(f)+4] || this.recheckNames[f] || this.centers[f]
        return `Show the ${name} center again with a neighboring face.`
      }
      return `Show the ${this.names[f]} center with ${this.names[top[f]]} on top. Hold all layers still.`
    }
    if (this.ask) return `Show the ${this.names[this.ask]} center with ${this.names[top[this.ask]]} on top to check the last turn.`
    if (this.live) return 'Turn one layer at a time. Keep two faces visible when you can.'
    const center = this.observed[offset(this.current)+4]
    if (center && !this.scans[this.current]) {
      const left = face(this.observed,this.current).filter(c=>!c).length
      return `Show the ${left===1 ? 'last square' : 'remaining '+left+' squares'} on the ${center} face.`
    }
    if (!this.count) return 'Show one, two or three faces. Hold still until the colors appear.'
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

  // With every center out of view, optical flow can still carry the last
  // coordinate frame. Only build a pose and guides, with no scan evidence.
  continuation(views,basis,rotation) {
    const layout = positions.find(p=>p.rotation===rotation)
    if (!layout) return
    const parts = views.map(({side,uncertain})=>{
      const {slot,inverse} = layout.mapping[side]
      return {slot,canonical:inverse.map(i=>uncertain.includes(i) ? '?' : null)}
    })
    return {parts,orientation:multiply(basis,layout.matrix),rotation,poseOnly:true}
  }

  // Pose is allowed to change on every camera frame. No saved sticker is
  // changed here. Two known centers determine a unique rigid orientation.
  locate(views,basis=identity) {
    const candidates = this.candidates(views,basis)
    if (this.tracker || this.count===6) return candidates[0] || null
    if (this.proof) for (const {f} of this.disputes(views)) {
      for (const frame of this.candidates(views,basis,false,f)) {
        const correction = this.correction(frame,f)
        if (correction) return {...frame,correction}
      }
    }
    const compatible = candidates.find(p=>this.fits(p.parts))
    if (compatible) {
      // An unfinished face in the review queue still needs two matching
      // readings, even when the second view happens to uncover every tile.
      const correction = this.review.length && this.correction(compatible)
      if (correction && (!this.scans[correction.slot] || this.deferred?.indices.includes(correction.index)))
        return {...compatible,correction}
      // An inferred color still needs a camera reading. When every
      // visible sticker on a face is already forced by the cube rules,
      // two agreeing observations are enough to confirm those samples.
      if (this.proof && !this.review.length) for (const part of compatible.parts) {
        const start = offset(part.slot)
        part.confirming = !this.scans[part.slot] && part.bad.length<=2 && !part.bad.includes(4) &&
          part.canonical.every((c,i)=>c==='?' || c===this.proof.stickers[start+i])
      }
      return compatible
    }
    if (this.proof) for (const frame of candidates) {
      const correction = this.correction(frame)
      if (correction) return {...frame,correction}
    }
    if (this.isolated.size && !this.review.length) {
      for (const change of this.disputes(views,true)) {
        // Prefer a legal relocation that preserves every color, unless
        // this would record the same ring twice with different centers.
        if (change.index%9!==4 && this.rearrange({views,basis})) break
        const repair = this.rearrange({views,basis},change)
        if (!repair) continue
        const part = repair.frame.parts.find(p=>p.side===change.side)
        const correction = {index:change.index,color:change.color,
          slot:part.slot,tile:part.inverse.indexOf(change.i)}
        return {...repair.frame,repair,correction}
      }
    }
    // A new pair may contradict even the center placement of a lone
    // face. Keep the original camera readings for a settled recheck.
    const fallback = candidates[0] || (this.isolated.size && !this.review.length &&
      this.candidates(views,basis,true)[0])
    return fallback ? {...fallback,conflict:true,views,basis} : null
  }

  candidates(views,basis,relax=false,reconsider) {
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
    const single = sensed.length===1
    const covered = readings.filter(v=>v.bad.includes(4) &&
      (!this.live || !single || v.bad.length<=3))
    const checkTurn = this.live && readings.filter(v=>v.bad.length<=3).length>=2 &&
      sensed.concat(covered).reduce((n,v)=>n+9-v.bad.length,0)>=14

    // Partial faces also have a measured center and a sticker pattern.
    // Ignoring them here can put the re-read on a different side or roll.
    const fixed = {...this.names}
    if (!this.tracker) for (const f of faces) {
      const center = this.observed[offset(f)+4]
      if (center) fixed[f]=center
    }
    const known = Object.fromEntries(Object.entries(fixed).map(([f,n])=>[n,f]))
    if (reconsider) delete fixed[reconsider]
    if (relax) for (const f of this.isolated) delete fixed[f]
    const next = scanOrder.find(f => !this.names[f])
    const main = sensed[0]
    const candidates = []
    let resolved, explanations = 0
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
        const stored = this.tracker ? face(this.tracker.view.state,slot) : face(this.observed,slot)
        if ((!this.review.length || this.count<6) && (!relax || known[name]===slot)) {
          const mismatches = canonical.filter((c,i)=>stored[i] && c!=='?' && c!==stored[i]).length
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
        if ((this.count===6 && this.review[0]===slot) || this.ask===slot) cost += 8*distance(matrix,rotationMatrix(pose[slot]))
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
      // while each masked center stays out of the evidence.
      if (!single || checkTurn || (!this.tracker && this.count<6)) {
        for (const view of covered) {
          const {slot,inverse} = mapping[view.side]
          parts.push({...view,slot,inverse,name:this.centers[slot],
            canonical:reindex(view.cells,inverse),ordered:reindex(view.samples,inverse)})
        }
      }
      const frame = {cost,parts,orientation,rotation}
      if (checkTurn) {
        const possible = this.tracker.visibleStates(parts)
        explanations += possible.size
        if (possible.size===1) {
          const [state] = possible
          if (single) resolved = {...frame,consistentState:state}
          else frame.consistentState = state
        }
        // One center leaves four possible rolls. Only use a covered
        // neighbor if both its placement and the turn are unambiguous
        // across all four. Otherwise keep just the visible center's face.
        if (single) frame.parts = parts.slice(0,1)
      }
      candidates.push(frame)
    }
    if (resolved && explanations===1) return [resolved]
    return candidates.sort((a,b)=>a.cost-b.cost)
  }

  // A lone square has no shared edge to establish its roll or which way
  // the user turned the body. On a settled contradiction, try moving
  // those *whole* grids before asking for another reading. Never split
  // a measured pair or accept an impossible intermediate. A proposed
  // color change has to pass the same two checks as a fixed face.
  rearrange({views,basis},change) {
    const base = this.samples.slice()
    if (change) base[change.index]=change.sample
    const loose = [...this.isolated].map(f=>{
      const samples = face(base,f)
      base.fill(null,offset(f),offset(f)+9)
      const turns = new Map()
      for (let i=0;i<4;i++) {
        const grid = rotate(samples,i)
        turns.set(labels(grid).join('/'),grid)
      }
      return {f,name:label(samples[4]),turns:[...turns.values()]}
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
          if (grid.some((c,i)=>c && samples[start+i] && label(samples[start+i])!==label(c))) continue
          const next = samples.slice()
          grid.forEach((c,i)=>{ if (c) next[start+i]=c })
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
  follow({orientation,rotation,parts,conflict,correction,poseOnly}) {
    if (poseOnly || conflict || correction) return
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
    if (frame.poseOnly) return {uncertain:[4]}
    const {parts,rotation} = frame
    if (!this.tracker && this.count<6) return this.scan(frame)
    this.follow(frame)
    this.current = parts[0].slot
    if (this.live) {
      const usable = parts.filter(v=>v.bad.length<=2 ||
        (parts.length>1 && v.clipped?.length===3 && v.bad.length===3 && !v.bad.includes(4)))
      if (!usable.some(v=>!v.bad.includes(4))) return {uncertain:parts[0].bad}
      const joint = parts.length>1 ? {
        grids:new Map(usable.map(v=>[v.slot,v.canonical.join('')])),rotation
      } : null
      // Optical flow keeps the original axes as the cube rotates. Bring
      // whichever side is now visible to the front in its measured roll.
      const trackedRotation = !joint && frame.tracked ?
        (rotation+' '+pose[usable[0].side]).trim() : undefined
      const result = this.tracker.observe(usable[0].cells.join(''),joint,trackedRotation)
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
    const first = !this.hasScan
    const reviewing = this.review.length
    // Two independently settled readings must agree on both the sticker
    // and its new color. A glimpse, an occlusion or a different correction
    // cannot count as the second reading.
    const previous = this.check
    const change = frame.correction
    this.check = null
    if (change) {
      const {index,color,slot} = change
      // SteadyViews can withhold flickering cells after locate(). Check
      // that the settled subset still supports the same correction.
      const confirmed = frame.repair ? change : this.correction(frame,index%9===4 ? slot : null)
      if (confirmed?.index!==index || confirmed.color!==color) return {uncertain:[]}
      if (previous?.index!==index || previous.color!==color) {
        this.check = change
        return {checking:true}
      }
      frame = {...frame,correction:null}
    }
    const repair = frame.repair || (frame.conflict && this.isolated.size && !this.review.length && this.rearrange(frame))
    if (frame.conflict && !repair) return this.recheck(frame.parts)
    if (repair) frame = repair.frame
    let {parts} = frame
    let staged = repair ? repair.samples : this.stage(parts,this.samples,change?.index)
    // A steady neighbor seen while the bad square was covered may now
    // fit. Only reuse it after seeing that square change, with no further
    // replacements and a fresh physical check of the combined readings.
    if (!repair && this.deferred && change && this.deferred.indices.includes(change.index)) {
      const combined = this.stage(this.deferred.parts,staged,change.index)
      if (combined && inferCube(labels(combined),true)) {
        staged = combined
        parts = [...parts,...this.deferred.parts]
      }
    }
    const observed = staged && labels(staged)
    const proof = observed && inferCube(observed)
    if (!proof) return this.recheck(parts)
    if (repair) {
      this.scans = {}
      this.names = {}
      this.link = null
      this.isolated = new Set(repair.placed.filter(f=>!this.joined.has(f)))
    }
    this.follow(frame)
    this.current = parts[0].slot
    this.samples = staged
    this.observed = observed
    this.proof = proof
    if (change) {
      // Any queued suspects were alternatives for the old contradiction.
      // Start from the new proof instead of asking for those faces too.
      this.review = []
      this.recheckNames = {}
      if (change.index%9===4) this.link = null
    }
    this.placements.clear()
    for (const part of parts) {
      if (first || parts.length>1) {
        this.joined.add(part.slot)
        this.isolated.delete(part.slot)
      } else if (!this.joined.has(part.slot) && observed[offset(part.slot)+4]) this.isolated.add(part.slot)
      if (readable(part)) this.review = this.review.filter(slot=>slot!==part.slot)
    }
    if (repair || !this.review.length) this.deferred = null
    for (const f of faces) {
      const samples = face(staged,f)
      if (samples.some(s=>!s)) continue
      this.scans[f] = samples
      this.names[f] = label(samples[4])
    }
    if (this.count===6) {
      this.review = []
      return this.validate()
    }
    const added = this.count-before
    if (change) return {corrected:true,added}
    if (added) return {added}
    if (this.review.length<reviewing) return {rechecked:true}
    if (parts.some(p=>p.bad.length)) return {uncertain:parts[0].bad}
    return {duplicate:true}
  }

  recheck(parts) {
    if (!this.proof) return {conflict:true}
    // Nothing from the rejected view reaches the replica. A direct
    // disagreement requests a fresh, complete reading of the same face.
    // With an unseen face, try withholding one previously measured
    // sticker at a time. Include unfinished faces. Never count a guess
    // as a measurement or erase a whole face to explain a single error.
    const changed = parts.filter(p=>p.name && this.scans[p.slot] &&
      p.canonical.some((c,i)=>c!=='?' && c!==this.observed[offset(p.slot)+i]))
    const queue = changed.map(p=>p.slot)
    const staged = this.stage(parts)
    if (!queue.length && staged) {
      const proposed = labels(staged)
      const measured = faces.filter(f=>this.observed[offset(f)+4])
      const indices = []
      for (const f of measured) {
        const start = offset(f)
        const overlap = parts.find(p=>p.slot===f)
        for (let i=start;i<start+9;i++) {
          if (i===start+4 || !this.observed[i]) continue
          if (overlap && overlap.canonical[i-start]!=='?') continue
          proposed[i] = null
          const possible = inferCube(proposed,true)
          proposed[i] = this.observed[i]
          if (possible) {
            queue.push(f)
            if (!overlap) break
            if (parts.length>1 && overlap.canonical.filter((c,j)=>c===this.observed[start+j]).length>=5)
              indices.push(i)
          }
        }
      }
      if (indices.length) this.deferred = {parts,indices}
      // Several wrong stickers may still require a full face re-read.
      if (!queue.length) for (const f of measured) {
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
    this.consensus = null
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
    if (frame.poseOnly) {
      this.clear()
      return
    }
    // Only remember multi-face observations that passed the motion check.
    if (live && frame.parts.length>1) this.joint = {orientation:frame.orientation,at:now}
    const stable = []
    // A finger moving across the shared edge can expose a different set
    // of cells every frame. Only shorten that wait when three readings
    // each identify the same unique position. Submit the latest reading
    // intact, so no stickers are spliced across different instants.
    const state = live && frame.consistentState
    if (!state) this.consensus = null
    else {
      if (this.consensus?.state!==state || now-this.consensus.last>220)
        this.consensus = {state,since:now,matches:0}
      this.consensus.last = now
      this.consensus.matches++
    }
    const confirmed = this.consensus && this.consensus.matches>=3 && now-this.consensus.since>=145
    const change = frame.correction
    const mode = live ? 'turn' : frame.conflict ? 'conflict' :
      change ? change.index+':'+change.color : 'scan'
    // Require three agreeing samples before using the shorter interval.
    // Uncertain patches, reviews and contradictions keep the full delay.
    const clear = frame.tracked && !change && !frame.conflict &&
      frame.parts.every(p=>!p.bad.length)
    for (const part of frame.parts) {
      const key = part.slot
      const cells = part.canonical
      const prior = this.pending.get(key)
      if (!prior || now-prior.last>1000 || prior.mode!==mode) {
        this.pending.set(key,{mode,cells,since:cells.map(()=>now),last:now,matches:1})
        continue
      }
      prior.matches = now-prior.last<=220 && cells.every((c,i)=>c===prior.cells[i]) ? prior.matches+1 : 1
      const quick = clear && prior.matches>=3 && frame.parts.length>=2
      const confirming = part.confirming && mode==='scan' && now-prior.last<=380
      const delay = confirming ? 95 : quick ? (live ? 85 : 180) : (live ? 145 : 270)
      const bad = []
      const canonical = cells.map((color,i)=>{
        if (color!==prior.cells[i]) prior.since[i]=now
        if (now-prior.since[i]>=delay) return color
        bad.push(i)
        return '?'
      })
      prior.last = now
      prior.cells = cells
      if (confirmed || !bad.length) stable.push(part)
      // A flickering corner must not restart a steady edge's clock.
      // Never combine different instants during a turn or use a subset
      // of a rejected grid to override a saved face.
      else if (!live && !frame.conflict && !frame.repair && canonical.filter(c=>c!=='?').length>=5) {
        stable.push({...part,canonical,bad:[...new Set([...part.bad,...bad])]})
      }
    }
    for (const [key,entry] of this.pending) {
      if (now-entry.last>220) this.pending.delete(key)
    }
    if (!stable.length || ((live || frame.repair) && stable.length!==frame.parts.length)) return
    if (change && !stable.some(p=>p.slot===change.slot && p.canonical[change.tile]===change.color)) return
    const key = stable.map(v=>v.slot+v.canonical.join('/')).sort().join('|')
    return {...frame,parts:stable,key:frame.rotation+':'+key}
  }
}
