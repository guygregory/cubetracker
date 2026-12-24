// Cube.js uses URFDLB facelets in row-major order, seen from outside each face.
const Cube = globalThis.Cube
export const faces = [...'URFDLB']
export const scanOrder = [...'FRBLUD']
export const face = (str, key) => str.slice(9 * faces.indexOf(key), 9 * (1 + faces.indexOf(key)))
export const centers = str => faces.map(f => face(str, f)[4]).join('')
export const opposite = { white:'yellow', yellow:'white', blue:'green', green:'blue', red:'orange', orange:'red' }

function parity(perm) {
  let result = 0
  perm.forEach((x, i) => {
    for (let j = 0; j < i; j++) if (x < perm[j]) result ^= 1
  })
  return result
}

export function valid(str) {
  if (str.length !== 54 || centers(str) !== 'URFDLB' ||
      faces.some(f => str.split(f).length !== 10)) return false
  const cube = Cube.fromString(str)
  // fromString silently leaves unmatched pieces at their initial values.
  return cube.asString() === str &&
    new Set(cube.cp).size === 8 && new Set(cube.ep).size === 12 &&
    cube.co.reduce((a,b) => a+b) % 3 === 0 &&
    cube.eo.reduce((a,b) => a+b) % 2 === 0 &&
    parity(cube.cp) === parity(cube.ep)
}

// Breadth-first order provides a preference for the smallest whole-cube
// rotation when symmetric sticker patterns leave the roll unobservable.
const rotations = []
const seen = new Set()
const queue = ['']
while (queue.length) {
  const alg = queue.shift()
  const key = centers(new Cube().move(alg).asString())
  if (seen.has(key)) continue
  seen.add(key)
  rotations.push(alg)
  for (const turn of ['x',"x'",'y',"y'",'z',"z'"]) queue.push((alg+' '+turn).trim())
}
export const pose = { F:'', R:'y', B:'y2', L:"y'", U:"x'", D:'x' }
export const top = { F:'U', R:'U', B:'U', L:'U', U:'B', D:'F' }
export function oriented(str, rotation, rear = false) {
  return Cube.fromString(str).move(rotation).move(rear ? 'y2' : '').asString()
}

// The four neighboring centers in top, right, bottom, left order as seen
// from each face. A whole-cube rotation maps both the face and its top edge.
const edges = { U:'BRFL', R:'UBDF', F:'URDL', D:'FRBL', L:'UFDB', B:'ULDR' }
export function rotate(grid, turns) {
  for (let i = 0; i < turns; i++) grid = [2,5,8,1,4,7,0,3,6].map(j => grid[j])
  return grid
}
export function project(stickers, rotation, rear = false) {
  const layout = centers(new Cube().move(rotation).move(rear ? 'y2' : '').asString())
  return faces.flatMap((f,i) => {
    const original = layout[i]
    const above = layout[faces.indexOf(top[f])]
    return rotate(face(stickers,original), edges[original].indexOf(above))
  })
}

const moves = [...'URFDLBMES'].flatMap(f => ['', "'", '2'].map(s => f+s))
function* neighbors(cube) {
  for (const move of moves) {
    const next = cube.clone().move(move)
    // Normalize slice moves so color labels always refer to the same centers.
    if ('MES'.includes(move[0])) next.move(next.upright())
    yield next
  }
}

function views(str, f) {
  return [0,1,2,3].map(i => rotate([...face(str,f)],i).join(''))
}

function agrees(actual,observed) {
  for (let i=0;i<9;i++) if (observed[i]!=='?' && observed[i]!==actual[i]) return false
  return true
}

function matches(state, evidence, aligned) {
  for (const [f, grid] of evidence) {
    const possible = aligned.has(f) ? [face(state,f)] : views(state,f)
    if (!possible.some(view => agrees(view,grid))) return false
  }
  return true
}

function nextFace(states, evidence) {
  let best, score = Infinity
  for (const f of faces) {
    if (evidence.has(f)) continue
    const groups = new Map()
    for (const state of states) {
      const key = face(state, f)
      groups.set(key, (groups.get(key) || 0) + 1)
    }
    const worst = Math.max(...groups.values())
    if (worst < score) {
      score = worst
      best = f
    }
  }
  return best
}

export class Tracker {
  constructor(state, rotation = '') {
    this.state = state
    this.rotation = rotation
    this.preview = null
    this.evidence = new Map()
    this.aligned = new Set()
    this.candidates = []
  }

  get view() {
    return this.preview ?? {state:this.state, rotation:this.rotation}
  }

  observe(grid, joint) {
    const f = grid[4]
    const prior = this.rotation
    const unchanged = this.state
    // In recovery we ask for a specific up direction. This distinguishes
    // possibilities that look identical under a half roll (e.g. R and L').
    if (!joint && this.requested && f !== this.requested) return { ask:this.requested }
    if (joint) {
      for (const [side,cells] of joint.grids) {
        this.evidence.set(side,cells)
        this.aligned.add(side)
      }
    } else if (!this.aligned.has(f)) this.evidence.set(f,grid)
    const fits = state => matches(state,this.evidence,this.aligned)
    let possible = this.candidates.filter(fits)
    if (!joint && this.requested && possible.length) {
      const aligned = possible.filter(s => agrees(face(s,f),grid))
      if (!aligned.length) return { ask:this.requested }
      possible = aligned
      this.aligned.add(f)
    }
    if (!possible.length && fits(unchanged)) possible.push(unchanged)
    if (!possible.length) {
      const one = [...neighbors(Cube.fromString(unchanged))]
      possible = one.map(c => c.asString()).filter(fits)
      if (!possible.length) {
        const unique = new Set()
        for (const c of one) for (const next of neighbors(c)) unique.add(next.asString())
        possible = [...unique].filter(fits)
      }
    }

    // Preview a hidden turn on a simple tilt, without discarding alternatives.
    // On a solved cube, B and F' can produce identical top views if the user
    // also rolled the cube by 180 degrees. An aligned side view resolves it.
    this.preview = null
    const from = centers(oriented(unchanged, prior))
    if (!joint && possible.length > 1 && this.evidence.size === 1 && f !== from[2] &&
        possible.every(s => face(s, from[2]) === face(unchanged, from[2]))) {
      const tilt = ['x',"x'",'y',"y'"].map(r => (prior+' '+r).trim())
        .find(r => centers(oriented(unchanged,r))[2] === f)
      if (tilt) {
        const hidden = possible.filter(s => agrees(face(oriented(s,tilt), 'F'),grid))
        if (hidden.length === 1) this.preview = {state:hidden[0], rotation:tilt}
      }
    }
    if (!joint && possible.length>1 && this.evidence.size===1 && f===from[2]) {
      const steady = possible.filter(s => agrees(face(oriented(s,prior),'F'),grid))
      if (steady.length===1) this.preview = {state:steady[0],rotation:prior}
    }
    if (possible.length === 1) {
      this.state = possible[0]
      if (joint) this.rotation = joint.rotation
      else if (this.requested) this.rotation = pose[f]
      else {
        const rotation = rotations.find(r =>
          agrees(face(oriented(this.state,(prior+' '+r).trim()),'F'),grid))
        const key = centers(oriented(this.state,(prior+' '+rotation).trim()))
        this.rotation = rotations.find(r => centers(new Cube().move(r).asString())===key)
      }
      this.requested = null
      this.evidence.clear()
      this.aligned.clear()
      this.candidates = []
      return { changed: this.state !== unchanged }
    }

    this.candidates = possible
    if (!possible.length && [...this.evidence.values()].some(g=>g.includes('?'))) {
      this.evidence.clear()
      this.aligned.clear()
      this.requested = null
      return {insufficient:true}
    }
    const ask = possible.length && nextFace(possible, this.evidence)
    this.requested = ask
    return ask ? { ask } : { recover: true }
  }
}

// All facelet permutations for a rigid cube viewed from a local camera frame.
// For each detected face, map its row-major cells back to the saved cube.
export const layouts = rotations.map(rotation => {
  const indices = project(Array.from({length:54},(_,i)=>i),rotation)
  const mapping = Object.fromEntries(faces.map(side => {
    const ids = face(indices,side)
    const slot = faces[Math.floor(ids[4]/9)]
    const order = ids.map(i => i%9)
    const inverse = order.map((_,i) => order.indexOf(i))
    return [side,{slot,inverse}]
  }))
  return {rotation,mapping}
})

// Recover the actual layer path for an accepted state change. Slice moves
// also change the center frame. Keep that change for the display animation.
export function transition(state,move) {
  const cube = Cube.fromString(state).move(move)
  const correction = 'MES'.includes(move[0]) ? cube.upright() : ''
  return {state:cube.move(correction).asString(),move,correction}
}
export function turnPath(before,after) {
  if (before===after) return []
  const one = []
  for (const move of moves) {
    const first = transition(before,move)
    if (first.state===after) return [first]
    one.push(first)
  }
  for (const first of one) for (const move of moves) {
    const second = transition(first.state,move)
    if (second.state===after) return [first,second]
  }
  return []
}
