import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import {hsv, classify} from '../src/colors.mjs'

globalThis.Cube = Cube
const { Tracker, face, project, oriented, valid, pose, faces } = await import('../src/model.mjs')
const { Session } = await import('../src/session.mjs')
const scramble = "R U F' L D2 B R' U R2 B' L F"
const initial = new Cube().move(scramble)
const solved = new Cube().asString()
const colors = {U:[246,245,242],R:[223,31,21],F:[18,85,214],D:[241,221,23],L:[247,117,11],B:[28,175,81]}
const samples = grid => [...grid].map(c => hsv(colors[c]))
const view = (cube,rotation) => face(oriented(cube.asString(),rotation),'F')

test('rejects single twists, flips, parity swaps and invalid facelets',() => {
  assert.ok(valid(initial.asString()))
  const cube = new Cube()
  cube.co[0] = 1
  assert.ok(!valid(cube.asString()))
  cube.co[0] = 0
  cube.eo[5] = 1
  assert.ok(!valid(cube.asString()))
  cube.eo[5] = 0
  ;[cube.cp[1],cube.cp[2]] = [cube.cp[2],cube.cp[1]]
  assert.ok(!valid(cube.asString()))
  assert.ok(!valid('F'+solved.slice(1)))
  assert.ok(!valid('U'.repeat(54)))
})

test('front and rear projections agree with the model for rotated scrambled faces',() => {
  for (const rotation of [...Object.values(pose),'x y','z','z2',"y' z'",'x2 z']) {
    for (const rear of [true,false]) {
      assert.equal(project([...initial.asString()],rotation,rear).join(''), oriented(initial.asString(),rotation,rear))
    }
  }
})

test('six unique faces reconstruct all 54 scrambled stickers and start automatically',() => {
  const session = new Session()
  for (const f of 'FFRBLFUD') session.observe(samples(face(initial.asString(),f)))
  assert.equal(session.count,6)
  assert.equal(session.live,true)
  assert.equal(session.tracker.state,initial.asString())
  assert.equal(session.tracker.rotation,'x')
})

test('a tilt alone then a hidden back turn on a solved cube',() => {
  const tracker = new Tracker(solved)
  assert.deepEqual(tracker.observe('U'.repeat(9)),{changed:false})
  assert.deepEqual(tracker.observe('F'.repeat(9)),{changed:false})
  const after = new Cube().move('B')
  assert.deepEqual(tracker.observe(view(after,'')),{changed:false})
  assert.equal(tracker.state,solved)
  const {ask} = tracker.observe(view(after,"x'"))
  // The replica catches up on the tilt, before any extra view is supplied.
  assert.equal(tracker.view.state,after.asString())
  assert.equal(tracker.view.rotation,"x'")
  assert.ok(faces.includes(ask))
  assert.deepEqual(tracker.observe(view(after,pose[ask])),{changed:true})
  assert.equal(tracker.state,after.asString())
})

test('an aligned side view can correct an upside-down hidden-turn estimate',() => {
  const tracker = new Tracker(solved)
  const after = new Cube().move("F'")
  const {ask} = tracker.observe(view(after,"x' z2"))
  assert.ok(faces.includes(ask))
  assert.equal(tracker.state,solved)
  assert.equal(tracker.view.state,new Cube().move('B').asString())
  tracker.observe(view(after,pose[ask]))
  assert.equal(tracker.state,after.asString())
  assert.equal(tracker.view.state,after.asString())
})

test('catch up after a short gap, including whole-cube rolls',() => {
  const tracker = new Tracker(initial.asString())
  const after = initial.clone().move('B R')
  const result = tracker.observe(view(after,"x' z"))
  assert.equal(result.changed,true)
  assert.equal(tracker.state,after.asString())
})

test('slice rotation keeps a consistent fixed-center state',() => {
  const tracker = new Tracker(initial.asString())
  const after = initial.clone().move('M')
  tracker.observe(view(after,''))
  assert.equal(oriented(tracker.state,tracker.rotation),after.asString())
})

test('ambiguous changes need one more face and hold the last confirmed state',() => {
  const tracker = new Tracker(solved)
  const after = new Cube().move('R')
  const {ask} = tracker.observe(view(after,''))
  assert.ok(faces.includes(ask))
  assert.equal(tracker.state,solved)
  tracker.observe(view(after,pose[ask]))
  assert.equal(tracker.state,after.asString())
})

test('uncertain colors are flagged, and a corrupt scan requests a review',() => {
  const session = new Session()
  for (const f of 'FRBLFUD') {
    const grid = samples(face(initial.asString(),f))
    if (f === 'R') grid[1] = hsv(colors.R)
    session.observe(grid)
  }
  assert.ok(session.review.length)
  assert.equal(session.live,false)
  assert.ok(session.count<6)
  for (const f of [...session.review]) session.observe(samples(face(initial.asString(),f)))
  assert.equal(session.tracker.state,initial.asString())
  const readings = samples('URFDLBURF')
  readings[2] = [286,1,222]
  assert.deepEqual(classify(readings,session.refs).uncertain,[2])
})

test('mirroring changes the scan direction cue without changing the cube',() => {
  const session = new Session()
  session.observe(samples(face(initial.asString(),'F')))
  assert.match(session.instruction(false),/left in the preview/)
  assert.match(session.instruction(true),/right in the preview/)
  assert.equal(session.count,1)
})

test('impossible observations trigger guided recovery while preserving the replica',() => {
  const session = new Session()
  for (const f of 'FRBLFUD') session.observe(samples(face(initial.asString(),f)))
  const held = session.display(false)
  assert.ok(session.observe(samples('FFFFFFFFF')).recover)
  assert.deepEqual(session.display(false),held)
  const fresh = initial.clone().move("D' B F2 R U").asString()
  for (const f of 'FRBLUD') session.observe(samples(face(fresh,f)))
  assert.ok(session.live)
  assert.equal(session.tracker.state,fresh)
})

test('a half-turn followed by a roll must not be mistaken for a hidden back turn',() => {
  const tracker = new Tracker(solved)
  const cube = new Cube().move('U2')
  const {ask} = tracker.observe(view(cube,'y z'))
  assert.ok(faces.includes(ask))
  assert.equal(tracker.state,solved)
  tracker.observe(view(cube,pose[ask]))
  assert.equal(tracker.state,cube.asString())
})

test('all single layers and rolls of the scrambled cube match after a revealing view',() => {
  for (const layer of 'URFDLBMES') for (const amount of ['',"'","2"]) {
    const turn = layer+amount
    const physical = initial.clone().move(turn)
    const normalized = physical.clone().move(physical.upright()).asString()
    for (const base of Object.values(pose)) for (const roll of ['', 'z', "z'", 'z2']) {
      const rotation = (base+' '+roll).trim()
      const tracker = new Tracker(initial.asString())
      let result = tracker.observe(view(physical,rotation))
      if (result.changed === false) {
        // Rolling the whole cube and twisting the face pointing directly
        // at the camera can look identical. Resolve that with an adjacent view.
        assert.equal(tracker.state,initial.asString())
        result = tracker.observe(view(physical,(rotation+' y').trim()))
      }
      for (let n=0; n<6 && result.ask; n++) {
        result = tracker.observe(face(normalized,result.ask))
      }
      assert.equal(tracker.state,normalized,turn+' seen from '+rotation)
    }
  }
})

test('every layer and camera direction resolves from three simultaneous faces',()=>{
  const joint = (session,cube,rotation) => {
    const seen = oriented(cube.asString(),rotation)
    const frame = session.locate([...'FRU'].map(side=>({side,samples:samples(face(seen,side))})))
    assert.ok(frame)
    return session.accept(frame)
  }
  for (const source of [new Cube(),new Cube().move('U'),initial]) {
    for (const layer of 'URFDLBMES') for (const suffix of ['',"'","2"]) {
      for (const rotation of Object.values(pose)) {
        const session = new Session()
        joint(session,source,'')
        joint(session,source,"y2 z'")
        assert.ok(session.live)
        assert.equal(joint(session,source,rotation).changed,false)
        const next = source.clone().move(layer+suffix)
        assert.equal(joint(session,next,rotation).changed,true)
        assert.equal(session.tracker.state,next.move(next.upright()).asString())
      }
    }
  }
})

test('a flickering edge does not interrupt scanning but turn evidence settles together',async()=>{
  const {SteadyViews} = await import('../src/session.mjs')
  const steady = new SteadyViews()
  const frame = s => ({rotation:'',parts:[...'FRU'].map(slot=>({slot,canonical:[slot==='U'?s:slot]}))})
  assert.equal(steady.select(frame('U'),0,false),undefined)
  const result = steady.select(frame('?'),300,false)
  assert.deepEqual(result.parts.map(v=>v.slot),['F','R'])
  assert.equal(steady.select(frame('U'),330,true),undefined)
  assert.equal(steady.select(frame('?'),510,true),undefined)
  assert.equal(steady.select(frame('?'),670,true).parts.length,3)
})

test('an unconfirmed view cannot rewrite the orientation or the last known edge',async()=>{
  const {SteadyViews} = await import('../src/session.mjs')
  const session = new Session()
  session.observe(samples(face(initial.asString(),'F')))
  const proposed = session.locate([{side:'F',samples:samples(face(initial.asString(),'R'))},
    {side:'L',samples:samples(face(initial.asString(),'F'))}])
  assert.ok(proposed)
  assert.notEqual(proposed.rotation,session.rotation)
  assert.equal(session.link,undefined)
  assert.equal(session.count,1)
  session.follow(proposed)
  assert.equal(session.rotation,proposed.rotation)
  assert.equal(session.link.red,'R')
  const steady = new SteadyViews()
  assert.equal(steady.select(proposed,0,false),undefined)
  assert.equal(steady.select(proposed,1200,false),undefined)
  assert.ok(steady.select(proposed,1510,false))
})

test('a lone rotating side during a twist does not roll the whole replica',async()=>{
  const {SteadyViews} = await import('../src/session.mjs')
  const {identity,multiply,rotate} = await import('../src/geometry.mjs')
  const steady = new SteadyViews()
  const view = (orientation,slots) => ({orientation,parts:[...slots].map(slot=>({slot,canonical:[slot]}))})
  const corner = multiply(rotate(identity[0],.55),rotate(identity[1],-.75))
  const twist = multiply(corner,rotate(identity[0],-.67))
  assert.equal(steady.rotatingLayer(view(corner,'FRU'),100),false)
  steady.select(view(corner,'FRU'),100,true)
  assert.equal(steady.rotatingLayer(view(twist,'R'),235),true)
  assert.equal(steady.rotatingLayer(view(rotate(identity[2],.6),'F'),270),false)
  assert.equal(steady.rotatingLayer(view(twist,'R'),620),false)
  assert.equal(steady.rotatingLayer(view(corner,'FRU'),880),false)
})

test('tilting straight from the fourth side needs no return to the first center',()=>{
  for (const [up,down] of [["y' x'","y' x"],["x' z2","x z2"],["x' z","x z'"]]) {
    const session = new Session()
    for (const r of ['','y','y2',"y'",up,down]) session.observe(samples(view(initial,r)))
    assert.ok(session.live)
    assert.equal(session.tracker.state,initial.asString())
    assert.equal(session.display(false).slice(18,27).join(),[...view(initial,down)].map(c=>session.names[c]).join())
  }
})
