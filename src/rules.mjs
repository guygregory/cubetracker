import {faces,opposite} from './model.mjs'

// Each row lists the stickers on one physical piece in Cube.js order,
// looking at each face from outside. A corner may cycle, never reflect.
const corners = [
  [8,9,20], [6,18,38], [0,36,47], [2,45,11],
  [29,26,15], [27,44,24], [33,53,42], [35,17,51]
]
const edges = [
  [5,10], [7,19], [3,37], [1,46], [32,16], [28,25],
  [30,43], [34,52], [23,12], [21,41], [50,39], [48,14]
]

const names = Object.keys(opposite)
const bits = Object.fromEntries(names.map((name,i)=>[name,1<<i]))
const color = new Map(names.map(name=>[bits[name],name]))
const unknown = value=>value==null || value==='blank' || value==='?'

// A cube may have either handedness of its color scheme. Learn this from
// the observations instead of assuming a particular color is on the right.
const schemes = []
for (const u of names) for (const r of names) for (const f of names) {
  const centers = [u,r,f,opposite[u],opposite[r],opposite[f]]
  if (new Set(centers).size===6) schemes.push(centers.map(c=>bits[c]))
}

const parity = new Uint8Array(1<<12)
for (let i=1;i<parity.length;i++) parity[i]=parity[i>>1]^(i&1)

// A bit at (2 * total twist + permutation parity) records a possible
// completion. For edges "twist" is a flip. Precompute how adding a single
// piece shifts these bits, so even a largely unknown cube stays small.
function pieceRules(positions) {
  const k = positions[0].length
  const shifts = Array.from({length:2*k},(_,step)=>
    Uint8Array.from({length:1<<(2*k)},(_,flags)=>{
      let result = 0
      for (let i=0;i<2*k;i++) if (flags & (1<<i)) {
        const twist = ((i>>1)+(step>>1))%k
        result |= 1<<(2*twist+((step^i)&1))
      }
      return result
    }))
  const pieces = positions.flatMap((indices,id)=>indices.map((_,twist)=>({
    id, bit:1<<id, twist,
    sides:indices.map((_,i)=>Math.floor(indices[(i+k-twist)%k]/9))
  })))
  return {k,positions,pieces,shifts}
}
const cornerRules = pieceRules(corners)
const edgeRules = pieceRules(edges)

// Match each position to a distinct piece. The occupied subset determines
// both the next position and how many inversions the next piece introduces.
// This bounds the search by 2^8 and 2^12 subsets, even with missing faces.
function match({k,positions,pieces,shifts},grid,scheme) {
  const rows = positions.map((indices,index)=>{
    const options = pieces.filter(({sides})=>
      indices.every((i,j)=>!grid[i] || grid[i]===scheme[sides[j]]))
    return {indices,index,options}
  }).sort((a,b)=>a.options.length-b.options.length)
  if (!rows[0].options.length) return
  const n = rows.length, all = (1<<n)-1
  const known = rows.filter(r=>r.options.length!==pieces.length).length
  let order = 0
  for (let i=0;i<n;i++) for (let j=0;j<i;j++) if (rows[j].index>rows[i].index) order ^= 1

  const memo = new Int8Array(1<<n).fill(-1)
  memo[all] = 1<<order
  function ways(i,used) {
    if (memo[used]!==-1) return memo[used]
    // With two completely free positions both permutations and every
    // orientation sum remain possible.
    if (i>=known && n-i>=2) return (1<<(2*k))-1
    let flags = 0
    for (const {id,bit,twist} of rows[i].options) {
      if (bit&used) continue
      const odd = parity[used>>(id+1)]
      flags |= shifts[2*twist+odd][ways(i+1,used|bit)]
    }
    return memo[used]=flags
  }

  // Follow only paths compatible with zero twist/flip sum and a parity
  // shared by corners and edges. Union all supported colors per sticker.
  function collect(allowed,output) {
    const visited = new Uint8Array(1<<n)
    let spare = 0
    function visit(i,used,needed) {
      needed &= ~visited[used]
      if (!needed || i===n) return
      visited[used] |= needed
      // With three free positions, any one can take any remaining piece
      // in any orientation. The last two absorb the parity and twist.
      if (i>=known && n-i>=3) {
        spare |= all^used
        return
      }
      const {indices,options} = rows[i]
      for (const {id,bit,twist,sides} of options) {
        if (bit&used) continue
        const odd = parity[used>>(id+1)]
        const next = shifts[2*((k-twist)%k)+odd][needed] & ways(i+1,used|bit)
        if (!next) continue
        for (let j=0;j<k;j++) output[indices[j]] |= scheme[sides[j]]
        visit(i+1,used|bit,next)
      }
    }
    visit(0,0,allowed)
    if (spare) {
      let possible = 0
      for (let id=0;id<n;id++) if (spare & (1<<id))
        for (const i of positions[id]) possible |= scheme[Math.floor(i/9)]
      for (let i=known;i<n;i++) for (const index of rows[i].indices) output[index] |= possible
    }
  }
  return {parities:ways(0,0)&3,collect}
}

// Input is 54 observed color names in URFDLB order. Guesses never become
// evidence. A null result means no physical 3x3 can match these readings.
export function inferCube(observed,checkOnly=false) {
  if (observed.length!==54) return null
  const grid = new Uint8Array(54)
  // Each color has one reserved center, four corners and four edges.
  const counts = [new Uint8Array(64),new Uint8Array(64)]
  for (let i=0;i<54;i++) {
    if (unknown(observed[i])) continue
    if (!Object.hasOwn(bits,observed[i])) return null
    const bit = bits[observed[i]]
    const cell = i%9
    if (cell!==4 && ++counts[cell%2][bit]>4) return null
    grid[i] = bit
  }
  const support = new Uint8Array(54)
  let solutions = 0
  for (const scheme of schemes) {
    if (scheme.some((bit,i)=>grid[9*i+4] && grid[9*i+4]!==bit)) continue
    const c = match(cornerRules,grid,scheme)
    if (!c?.parities) continue
    const e = match(edgeRules,grid,scheme)
    const common = c.parities & e?.parities
    if (!common) continue
    if (checkOnly) return true
    solutions++
    scheme.forEach((bit,i)=>{ support[9*i+4] |= bit })
    c.collect(common,support)
    e.collect(common,support)
  }
  if (!solutions) return null
  const stickers = Array.from(support,mask=>color.get(mask) || 'blank')
  const centers = {}
  faces.forEach((f,i)=>{
    const name = color.get(support[9*i+4])
    if (name) centers[f]=name
  })
  return {stickers,centers,allows:(index,name)=>!!(support[index]&bits[name])}
}
