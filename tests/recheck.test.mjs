import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import {palette} from './frames.mjs'
import {hsv} from '../src/colors.mjs'

globalThis.Cube = Cube
const {Session,SteadyViews} = await import('../src/session.mjs')
const {face,rotate,project,pose} = await import('../src/model.mjs')
const {inferCube} = await import('../src/rules.mjs')

// A stickerless cube viewed yellow first, then orange, white and blue.
// The blue face appeared with a green reading on its yellow edge while
// the red corner was still obscured. The two incomplete faces matter.
const names = {W:'white',Y:'yellow',O:'orange',R:'red',G:'green',B:'blue'}
const paint = grid=>[...grid].map(c=>names[c])
const paletteKeys = {W:'U',Y:'D',B:'F',G:'B',O:'L',R:'R'}
const view = (grid,uncertain=[],side='F')=>({
  side,uncertain,samples:[...grid].map(c=>hsv(palette[paletteKeys[c]]))
})
const read = (grid,uncertain=[],side='F')=>({side,uncertain,samples:[...grid].map(c=>hsv(palette[c]))})
const yellow='BOGGYBGRB', orange='RRGWOYWOY', white='YOOBWGBRW'
const blue='WBRWBYRGG', bad='WBRWBGRGG', red='YWWORYYRB', green='OBOGGWRYO'
const accept = (s,...views)=>{
  const frame = s.locate(views)
  assert.ok(frame)
  const result = s.accept(frame)
  assert.ok(inferCube(s.stickers,true))
  return result
}
function partial() {
  const s = new Session()
  accept(s,view(yellow,[1]))
  accept(s,view(yellow),view(orange,[],'R'))
  accept(s,view(orange))
  accept(s,view(white,[1]))
  accept(s,view(bad,[2]))
  assert.equal(s.count,2)
  assert.equal(s.inferred.filter(Boolean).length,12)
  assert.deepEqual(face(s.display(false),'F'),paint(bad))
  return s
}

test('an early color error on a partial face can be corrected while a different sticker stays hidden',()=>{
  const s=partial()
  const saved=s.samples.slice()
  assert.ok(accept(s,view(blue,[2])).checking)
  assert.deepEqual(s.samples,saved)
  assert.ok(accept(s,view(blue,[2])).corrected)
  assert.equal(s.count,2)
  assert.deepEqual(s.review,[])
  assert.deepEqual(face(s.display(false),'F'),paint(blue))
  assert.match(s.instruction(false),/last square on the blue face/)
  assert.equal(face(s.inferred,'U').filter(Boolean).length,1)
  assert.equal(saved.filter((v,i)=>s.samples[i]!==v).length,1)
  assert.deepEqual(s.stickers,inferCube(s.observed).stickers)
  accept(s,view(blue))
  assert.equal(s.count,3)
  accept(s,view(blue,[0,3]),view(red,[],'R'))
  accept(s,view(white))
  assert.equal(s.count,5)
  assert.deepEqual(face(s.stickers,'D'),paint(green))
  assert.equal(s.live,false)
  accept(s,view(green))
  assert.ok(s.live)
  const actual = ['GGRYBWRBW',orange,yellow,green,'YOYRRWBYW',white]
  assert.deepEqual(s.stickers,paint(actual.join('')))
})

test('an isolated outlier or a covered sticker cannot displace a correct reading',()=>{
  const s=new Session()
  accept(s,view(blue))
  const held = s.samples.slice()
  assert.ok(accept(s,view(bad)).checking)
  accept(s,view(bad,[5]))
  assert.ok(accept(s,view(bad)).checking)
  accept(s,view(blue))
  assert.deepEqual(s.samples,held)
  assert.deepEqual(s.review,[])
  assert.ok(accept(s,view(bad)).checking)
  assert.deepEqual(s.samples,held)
})

test('a confirmed single change preserves matching stickers through a roll and a new neighbor',()=>{
  const s=new Session()
  accept(s,view(bad))
  const prior = face(s.samples,'F')
  assert.ok(accept(s,view(rotate([...blue],1),[2])).checking)
  const result = accept(s,view(blue,[1]),view(red,[],'R'))
  assert.ok(result.corrected)
  assert.equal(s.count,2)
  assert.deepEqual(face(s.stickers,'F'),paint(blue))
  assert.deepEqual(face(s.stickers,'R'),paint(red))
  assert.equal(prior.filter((v,i)=>v!==face(s.samples,'F')[i]).length,1)
})

test('the sticker check is tied to a location and a replacement color',()=>{
  const s=new Session()
  accept(s,view(bad))
  for (const grid of [blue,'WBRWBORGG','WBRWBGYGG',blue]) {
    assert.ok(accept(s,view(grid)).checking)
    assert.deepEqual(face(s.stickers,'F'),paint(bad))
  }
  assert.ok(accept(s,view(blue)).corrected)
  assert.deepEqual(face(s.stickers,'F'),paint(blue))
})

test('later neighbors can point back to an unfinished face without rechecking good faces',()=>{
  const s=partial()
  const held=s.samples.slice()
  assert.ok(accept(s,view(white),view('YOYRRWBYW',[],'R')).conflict)
  assert.deepEqual(s.samples,held)
  assert.match(s.instruction(false),/blue/)
  assert.ok(!s.review.includes('F') && !s.review.includes('R'))
  assert.ok(accept(s,view(blue,[2])).checking)
  assert.ok(accept(s,view(blue,[2])).corrected)
  assert.deepEqual(s.review,[])
  assert.match(s.instruction(false),/blue/)
  accept(s,view(white),view('YOYRRWBYW',[],'R'))
  assert.equal(s.count,4)
  assert.deepEqual(s.review,[])
})

test('flicker at another square does not starve a correction, or certify a hidden tile',()=>{
  const s=partial(), steady=new SteadyViews()
  for (const start of [0,400]) {
    let result
    for (let dt=0;dt<=300;dt+=50) {
      const frame=s.locate([view(blue,dt%100 ? [] : [2])])
      const stable=steady.select(frame,start+dt,false)
      if (stable) result=s.accept(stable)
    }
    if (!start) assert.ok(result?.checking)
    else assert.ok(result?.corrected)
    steady.clear()
  }
  assert.equal(s.count,2)
  assert.deepEqual(face(s.display(false),'F'),paint(blue))
  assert.equal(face(s.inferred,'U').filter(Boolean).length,1)
})

test('a neighbor blocked by a covered mistake can be reused after seeing the correct edge',()=>{
  const s=partial()
  const held=s.samples.slice()
  assert.ok(accept(s,view(blue,[5]),view(red,[],'R')).conflict)
  assert.deepEqual(s.samples,held)
  assert.match(s.instruction(false),/blue/)
  assert.ok(accept(s,view(blue,[2])).checking)
  assert.deepEqual(s.samples,held)
  assert.ok(accept(s,view(blue,[2])).corrected)
  assert.equal(s.count,4)
  assert.deepEqual(face(s.stickers,'L'),paint('YOYRRWBYW'))
  assert.deepEqual(s.review,[])
  accept(s,view(white))
  assert.ok(accept(s,view(green)).started)
})

test('a corrected center does not create a second copy of a face',()=>{
  for (const paired of [false,true]) {
    const s=new Session()
    accept(s,view('WBRWGYRGG',[5]))
    const again = paired ? [view(blue,[3]),view(red,[],'R')] : [view(rotate([...blue],1))]
    assert.ok(accept(s,...again).checking)
    assert.equal(s.centers.F,'green')
    assert.equal(s.count,0)
    assert.ok(accept(s,...again).corrected)
    assert.deepEqual(face(s.stickers,'F'),paint(blue))
    assert.equal(s.centers.F,'blue')
    assert.equal(s.centers.B,'green')
    assert.equal(s.count,paired ? 2 : 1)
    assert.equal(s.observed.filter((v,i)=>i%9===4 && v==='green').length,0)
  }
})

test('a second measured center on the same axis protects both identities',()=>{
  const s=new Session()
  accept(s,view('BBBBBBBBB'))
  accept(s,view('GGGGGGGGG'))
  const held=s.stickers
  for (let attempt=0;attempt<3;attempt++) {
    const frame=s.locate([view('BBBBRBBBB')])
    assert.equal(frame?.correction,undefined)
    if (frame) s.accept(frame)
    assert.deepEqual(s.stickers,held)
    assert.deepEqual(s.names,{F:'blue',B:'green'})
  }
})

test('a mistaken isolated center can move without copying the face or moving a known neighbor',()=>{
  const state=new Cube().move("R2 F L2 D' B'").asString()
  for (const [previous,slot,wrong] of [['F','R','B'],['FR','B','L']]) {
    const s=new Session()
    for (const f of previous) accept(s,read(face(state,f)))
    const anchor=face(s.samples,'F')
    const real=face(state,slot)
    const mistaken=[...real]
    mistaken[4]=wrong
    accept(s,read(mistaken,[5]))
    const saved=s.samples.slice()
    assert.ok(accept(s,read(real,[5])).checking)
    assert.deepEqual(s.samples,saved)
    assert.ok(accept(s,read(real,[5])).corrected)
    assert.deepEqual(face(s.samples,'F'),anchor)
    assert.equal(s.observed.filter(Boolean).length,9*previous.length+8)
    for (const side of [slot,'F','B','D']) {
      const seen=project([...state],pose[side])
      accept(s,...[...'FRU'].map(f=>read(face(seen,f),[],f)))
      if (s.live) break
    }
    assert.ok(s.live)
    assert.equal(s.tracker.state,state)
  }
})

test('a corrected corner can also resolve a previous isolated roll without losing any tiles',()=>{
  const state=new Cube().move("R U F' L D2 B R' U R2 B' L F").asString()
  const s=new Session()
  for (const f of 'FR') accept(s,read(face(state,f)))
  const real=face(state,'B'), mistaken=[...real]
  mistaken[0]='L'
  accept(s,read(mistaken,[1]))
  const held=s.samples.slice()
  assert.ok(accept(s,read(real,[1])).checking)
  assert.deepEqual(s.samples,held)
  assert.ok(accept(s,read(real,[1])).corrected)
  assert.equal(s.observed.filter(Boolean).length,26)
  accept(s,read(real),read(face(state,'L'),[],'R'))
  assert.equal(s.count,4)
  for (const f of 'UD') accept(s,read(face(state,f)))
  assert.equal(s.tracker.state,state)
})

test('no number of identical rechecks can insert a physically impossible sticker',()=>{
  const s=new Session()
  accept(s,view('BBBBBBBBB'),view('RRRRRRRRR',[],'R'))
  const saved=s.samples.slice()
  for (let attempt=0;attempt<4;attempt++) {
    const frame=s.locate([view('BBBBBBBBB'),view('RRRBRRRRR',[],'R')])
    assert.ok(frame.conflict)
    assert.ok(s.accept(frame).conflict)
    assert.deepEqual(s.samples,saved)
    assert.equal(s.stickers.filter(c=>c==='blue').length,9)
  }
})
