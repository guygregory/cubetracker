// Cube.js uses URFDLB facelets in row-major order, seen from outside each face.
const Cube = globalThis.Cube
export const faces = [...'URFDLB']
export const scanOrder = [...'FRBLUD']
export const face = (str, key) => str.slice(9 * faces.indexOf(key), 9 * (1 + faces.indexOf(key)))
export const centers = str => faces.map(f => face(str, f)[4]).join('')
export const opposite = { white:'yellow', yellow:'white', blue:'green', green:'blue', red:'orange', orange:'red' }

// Each row lists the stickers on one physical piece in Cube.js order,
// looking at each face from outside. A corner may cycle, never reflect.
export const cornerFacelets = [
  [8,9,20], [6,18,38], [0,36,47], [2,45,11],
  [29,26,15], [27,44,24], [33,53,42], [35,17,51]
]
export const edgeFacelets = [
  [5,10], [7,19], [3,37], [1,46], [32,16], [28,25],
  [30,43], [34,52], [23,12], [21,41], [50,39], [48,14]
]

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
// A layer turn always moves the same facelet positions. Ask Cube.js once
// per move, including its center correction, then use the same mapping
// for live recognition and for finding the animation path.
const turns = new Map(moves.map(move=>{
  const cube = new Cube().move(move)
  const correction = 'MES'.includes(move[0]) ? cube.upright() : ''
  cube.move(correction)
  const source = Array.from({length:54},(_,i)=>i)
  function place(pieces,permutation,orientation) {
    for (const [i,target] of pieces.entries()) {
      const from = pieces[permutation[i]]
      for (let k=0;k<target.length;k++)
        source[target[(k+orientation[i])%target.length]] = from[k]
    }
  }
  place(cornerFacelets,cube.cp,cube.co)
  place(edgeFacelets,cube.ep,cube.eo)
  return [move,{source,correction}]
}))

function moved(state,move) {
  const {source} = turns.get(move)
  let result = ''
  for (let i=0;i<54;i++) result += state[source[i]]
  return result
}

function agrees(actual,observed,start=0,source) {
  for (let i=0;i<observed.length;i++) {
    const index = source ? source[start+i] : start+i
    if (observed[i]!=='?' && observed[i]!==actual[index]) return false
  }
  return true
}

// Rotate an unaligned observation once. During a two-turn search, test
// only these positions before constructing any new 54-sticker strings.
function matcher(evidence,aligned) {
  const checks = Array.from(evidence,([f,grid])=>({
    start:9*faces.indexOf(f),
    rolls:aligned.has(f) ? [grid] : [0,1,2,3].map(i=>rotate([...grid],i))
  }))
  return (state,source)=>checks.every(({start,rolls})=>
    rolls.some(cells=>agrees(state,cells,start,source)))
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

  // Evaluate a proposed alignment without changing the tracker. A rotating
  // cube can expose different stickers in successive frames even when
  // they all identify the same layer turn. Check pending candidates,
  // the last confirmed state and every single layer turn from it.
  visibleStates(parts) {
    const matches = (state,source)=>parts.every(p=>
      agrees(state,p.canonical,9*faces.indexOf(p.slot),source))
    const options = new Set(this.candidates.filter(s=>matches(s)))
    if (matches(this.state)) options.add(this.state)
    for (const [move,{source}] of turns)
      if (matches(this.state,source)) options.add(moved(this.state,move))
    return options
  }

  observe(grid, joint, trackedRotation) {
    const f = grid[4]
    // A tracked single face can have a different roll from our last
    // confirmed observation. Use it to choose the preview, keeping all
    // physically possible turns until an independent view resolves them.
    const prior = trackedRotation ?? this.rotation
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
    const fits = matcher(this.evidence,this.aligned)
    let possible = this.candidates.filter(s=>fits(s))
    if (!joint && this.requested && possible.length) {
      const aligned = possible.filter(s => agrees(face(s,f),grid))
      if (!aligned.length) return { ask:this.requested }
      possible = aligned
      this.aligned.add(f)
    }
    if (!possible.length && fits(unchanged)) possible.push(unchanged)
    if (!possible.length) {
      const one = moves.map(move=>moved(unchanged,move))
      possible = one.filter(s=>fits(s))
      if (!possible.length) {
        const unique = new Set()
        for (const first of one) for (const move of moves) {
          if (fits(first,turns.get(move).source)) unique.add(moved(first,move))
        }
        possible = [...unique]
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
  return {state:moved(state,move),move,correction:turns.get(move).correction}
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
    if (agrees(first.state,after,0,turns.get(move).source))
      return [first,transition(first.state,move)]
  }
  return []
}
