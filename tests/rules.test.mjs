import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import {hsv} from '../src/colors.mjs'
import {palette} from './frames.mjs'

globalThis.Cube=Cube
const {inferCube} = await import('../src/rules.mjs')
const {Session} = await import('../src/session.mjs')
const {face,faces,rotate,valid} = await import('../src/model.mjs')
const colors = {U:'white',R:'red',F:'blue',D:'yellow',L:'orange',B:'green'}
const state = new Cube().move("R U F' L D2 B R' U R2 B' L F").asString()
const painted = (str,scheme=colors)=>[...str].map(f=>scheme[f])
const readings = str=>[...str].map(f=>hsv(palette[f]))
const empty = ()=>Array(54).fill(null)
const partial = values=>Object.assign(empty(),values)

test('opposite centers are forced immediately, the last pair waits for evidence',()=>{
  const grid = empty()
  assert.ok(inferCube(grid).stickers.every(c=>c==='blank'))
  grid[22]='blue'
  assert.deepEqual(inferCube(grid).centers,{F:'blue',B:'green'})
  grid[4]='white'
  const two = inferCube(grid)
  assert.deepEqual(two.centers,{U:'white',D:'yellow',F:'blue',B:'green'})
  assert.equal(two.stickers[13],'blank')
  assert.ok(two.allows(13,'orange') && two.allows(13,'red'))
  assert.equal(two.allows(13,'yellow'),false)
  grid[13]='red'
  assert.deepEqual(inferCube(grid).centers,colors)
  grid[13]='orange'
  assert.deepEqual(inferCube(grid).centers,{...colors,R:'orange',L:'red'})
  grid[13]='green'
  assert.equal(inferCube(grid),null)
  grid[13]='blue'
  assert.equal(inferCube(grid),null)
})

test('partial readings cannot use nonexistent or repeated physical pieces',()=>{
  // UF and UR edges, then UFR and UFL corners.
  for (const impossible of [
    {7:'blue',19:'blue'}, {7:'blue',19:'green'},
    {7:'blue',19:'white',5:'white',10:'blue'},
    {8:'red',9:'red'}, {8:'red',20:'orange'},
    {8:'white',9:'blue',20:'red',6:'blue',18:'red',38:'white'},
    {4:'white',13:'red',22:'blue',8:'white',9:'blue',20:'red'}
  ]) assert.equal(inferCube(partial(impossible)),null,JSON.stringify(impossible))
  const tooMany = empty()
  tooMany.fill('blue',18,27)
  tooMany[1] = 'blue'
  assert.equal(inferCube(tooMany),null)
  tooMany[22] = null // still needs one center
  assert.equal(inferCube(tooMany),null)
  assert.equal(inferCube(partial({1:'red',3:'red',5:'red',7:'red',16:'red'})),null)
  assert.equal(inferCube(partial({10:'violet'})),null)
  assert.equal(inferCube([]),null)
})

test('a missing corner sticker is deduced by handedness even with most pieces unseen',()=>{
  const grid = partial({4:'white',13:'red',22:'blue',8:'white',9:'red'})
  const proof = inferCube(grid)
  assert.equal(proof.stickers[20],'blue')
  assert.equal(proof.stickers[19],'blank')
  assert.equal(proof.allows(20,'green'),false)
  assert.equal(grid[20],null)
  grid[9] = 'blue'
  assert.equal(inferCube(grid).stickers[20],'orange')
})

test('flips, twists and swapped pieces fail before the last stickers are scanned',()=>{
  for (const field of ['eo','co','cp','ep']) {
    const cube = new Cube().move("F L B2 R D'")
    if (field.endsWith('o')) cube[field][0] = (cube[field][0]+1)%(field==='co'?3:2)
    else [cube[field][0],cube[field][1]] = [cube[field][1],cube[field][0]]
    const grid = painted(cube.asString())
    assert.equal(inferCube(grid),null)
    grid[49]=grid[36]=null
    assert.equal(inferCube(grid),null)
    assert.equal(inferCube(grid,true),null)
  }
})

test('each new face narrows the possibilities without excluding a legal scramble',()=>{
  for (const scheme of [colors,{...colors,R:'orange',L:'red'}]) {
    for (const str of [state,new Cube().asString(),new Cube().move("B2 U F' R2 D L U").asString()]) {
      const actual = painted(str,scheme), observed = empty()
      let previous
      for (const f of 'FRUBLD') {
        const start=9*faces.indexOf(f)
        observed.splice(start,9,...actual.slice(start,start+9))
        const proof = inferCube(observed)
        assert.ok(proof)
        for (const [i,name] of actual.entries()) {
          assert.ok(proof.allows(i,name))
          assert.ok(proof.stickers[i]==='blank' || proof.stickers[i]===name)
          if (previous) for (const color of Object.values(colors)) {
            if (proof.allows(i,color)) assert.ok(previous.allows(i,color))
          }
        }
        previous = proof
      }
      assert.deepEqual(previous.stickers,actual)
    }
  }
})

test('the supported colors agree with an independent exhaustive search of a near-complete cube',()=>{
  for (const holes of [[5,10,7,19,3,37],[8,9,20,6,18,38],[8,9,20,7,19,13,40]]) {
    const observed = painted(state)
    for (const i of holes) observed[i]=null
    const proof = inferCube(observed)
    const possible = holes.map(()=>new Set())
    const letters = [...state]
    function visit(step,remaining) {
      if (!remaining.length) {
        if (valid(letters.join(''))) holes.forEach((index,i)=>possible[i].add(colors[letters[index]]))
        return
      }
      for (const f of new Set(remaining)) {
        letters[holes[step]]=f
        const rest = remaining.slice()
        rest.splice(rest.indexOf(f),1)
        visit(step+1,rest)
      }
    }
    visit(0,holes.map(i=>state[i]))
    holes.forEach((index,i)=>{
      const supported = Object.values(colors).filter(name=>proof.allows(index,name))
      assert.deepEqual(new Set(supported),possible[i])
      assert.equal(proof.stickers[index],supported.length===1?supported[0]:'blank')
    })
  }
})

test('an inferred sixth face stays unconfirmed until the camera actually sees it',()=>{
  const session = new Session()
  for (const f of 'FRBLU') session.observe(readings(face(state,f)))
  assert.equal(session.count,5)
  assert.equal(session.live,false)
  assert.equal(session.names.D,undefined)
  assert.deepEqual(session.stickers,painted(state))
  assert.ok(face(session.inferred,'D').every(Boolean))
  assert.ok(face(session.samples,'D').every(s=>s===null))
  session.observe(readings(face(state,'D')))
  assert.ok(session.live)
  assert.deepEqual(session.inferred,[])
  assert.equal(session.tracker.state,state)
})

test('a later face can resolve the placement and roll of an earlier isolated reading',()=>{
  const scramble = new Cube().move("B' U' F U B L2 U' R' U' U2 U' U F' L R2 B2 U B2").asString()
  for (const [order,turns] of [['FRBLUD',[0,1,0,0,0,0]],['FLBRUD',[0,3,1,2,2,1]]]) {
    const session = new Session()
    for (const [i,f] of [...order].entries()) {
      const scan = rotate(readings(face(scramble,f)),turns[i])
      const result = session.observe(scan)
      assert.ok(!result.conflict)
      assert.equal(session.count,i+1)
      assert.ok(inferCube(session.stickers,true))
    }
    assert.deepEqual(session.names,colors)
    assert.equal(session.tracker.state,scramble)
  }
})

test('a contradictory view cannot save a tenth blue sticker or shift the reference pose',()=>{
  const session = new Session()
  session.observe(readings('FFFFFFFFF'))
  const before = structuredClone(session.stickers)
  const pose = session.orientation
  const frame = session.locate([{side:'F',samples:readings('URFBUFBLF')}])
  assert.ok(frame.conflict)
  session.follow(frame)
  assert.ok(session.accept(frame).conflict)
  assert.equal(session.orientation,pose)
  assert.deepEqual(session.stickers,before)
  assert.equal(session.count,1)
  assert.ok(session.review.includes('F'))
  assert.ok(inferCube(session.stickers))
})

test('a false solid face can be repaired by a checked reread without resetting',()=>{
  const session = new Session()
  session.observe(readings('FFFFFFFFF'))
  const correct = readings('LFLDFURFU')
  assert.ok(session.observe(correct).conflict)
  assert.deepEqual(face(session.stickers,'F'),Array(9).fill('blue'))
  assert.deepEqual(session.review,['F'])
  assert.ok(session.observe(correct).rechecked)
  assert.deepEqual(face(session.stickers,'F'),painted('LFLDFURFU'))
  assert.deepEqual(session.review,[])
})

test('if adjacent faces cannot share their edge, neither is committed',()=>{
  const session = new Session()
  const frame = session.locate([
    {side:'F',samples:readings('FFFFFFFFF')},
    {side:'R',samples:readings('RRRFRRRRR')}
  ])
  assert.ok(frame.conflict)
  assert.ok(session.accept(frame).conflict)
  assert.equal(session.count,0)
  assert.ok(session.stickers.every(c=>c==='blank'))
  assert.deepEqual(session.review,[])
})
