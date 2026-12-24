import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import {distance,identity,rotate} from '../src/geometry.mjs'
import {GuideFilter,MotionFilter,StableText} from '../src/stability.mjs'

globalThis.Cube = Cube
const {layouts} = await import('../src/model.mjs')

const sample = (angle=0,size=.45,center=[0,0]) => ({
  orientation:rotate(identity[1],angle), size, focal:1.5, center
})

test('stationary measurements are damped without slowing a deliberate rotation or zoom',()=>{
  for (const interval of [33,80,150]) {
    const motion = new MotionFilter()
    let time=0
    assert.equal(motion.update(sample(),time),undefined)
    time+=100
    motion.update(sample(),time)
    let jitter=0, scale=0
    for (let i=0;i<24;i++) {
      const sign = i%2 ? -1 : 1
      const pose = motion.update(sample(sign*.044,.45+sign*.009),time+=interval)
      jitter = Math.max(jitter,distance(identity,pose.orientation))
      scale = Math.max(scale,Math.abs(pose.size-.45))
    }
    assert.ok(jitter<.024,'angle at '+interval+' ms')
    assert.ok(scale<.005,'size at '+interval+' ms')
    for (let i=1;i<=12;i++) {
      const goal = sample(.08*i,.45+i*.014)
      const pose = motion.update(goal,time+=interval)
      assert.ok(distance(goal.orientation,pose.orientation)<.096)
      assert.ok(Math.abs(pose.size-goal.size)<.018)
    }
  }
})

test('one-frame flips, scale errors, dropouts and background grids cannot displace the cube',()=>{
  const motion = new MotionFilter()
  const good = sample(.36)
  assert.equal(motion.update(good,0),undefined)
  const held = motion.update(good,80)
  const outliers = [sample(-.9),sample(.36,.2),sample(.36,.45,[.3,.25]),sample(.6),sample(.36,.45,[.11,0])]
  for (const [i,outlier] of outliers.entries()) {
    assert.equal(motion.update(outlier,120+i*110),undefined)
    assert.deepEqual(motion.update(good,160+i*110),held)
  }
  assert.equal(motion.update(sample(1.55),1000),undefined)
  const next = motion.update(sample(1.57),1080)
  assert.ok(distance(next.orientation,sample(1.57).orientation)<.001)
  motion.clear()
  assert.equal(motion.update(good,1120),undefined)
})

test('alternating tilt estimates settle while a sustained change still gets through',()=>{
  const motion = new MotionFilter()
  motion.update(sample(),0)
  motion.update(sample(),80)
  for (let i=2;i<22;i++) {
    const sign = i%2 ? 1 : -1
    const pose = motion.update(sample(.12*sign,.45+.023*sign),80*i)
    if (i>10) {
      assert.ok(distance(identity,pose.orientation)<.014)
      assert.ok(Math.abs(pose.size-.45)<.003)
    }
  }
  const target = sample(.32,.55)
  motion.update(target,1800)
  const pose = motion.update(target,1880)
  assert.ok(distance(target.orientation,pose.orientation)<.025)
  assert.ok(Math.abs(target.size-pose.size)<.005)
})

const vertices = Array.from({length:16},(_,k)=>[120+50*(k%4),70+50*Math.floor(k/4)])
const face = (slot,dx=0,bad=false) => ({
  slot,vertices:vertices.map(([x,y])=>[x+dx,y]),
  inverse:[0],canonical:[...(bad?'?FFFFFFFF':'FFFFFFFFF')]
})

test('a change of leading face or corner keeps each grid on its own stickers',()=>{
  const guides = new GuideFilter()
  const first = face('F'), other = face('R',150)
  guides.update([first,other],0)
  const rolled = {...first,inverse:[2],vertices:vertices.map((_,i)=>
    vertices[Math.floor(i/4)+4*(3-i%4)])}
  const stable = guides.update([other,rolled],75)
  assert.deepEqual(stable[0].vertices,first.vertices)
  assert.deepEqual(stable[1].vertices,other.vertices)
  const shifted = guides.update([face('F',2),other],115)
  assert.ok(shifted[0].vertices[0][0]>120 && shifted[0].vertices[0][0]<121)
  assert.equal(guides.update([face('F',55)],155).length,1)
  assert.equal(guides.update([face('F',55)],200)[0].vertices[0][0],175)
})

test('warning polygons cover the right stickers in all 24 cube orientations',()=>{
  for (const {mapping} of layouts) for (const {slot,inverse} of Object.values(mapping)) {
    const guides = new GuideFilter()
    const [grid] = guides.update([{...face(slot),inverse}],0)
    for (const [i,local] of inverse.entries()) {
      const j = i+Math.floor(i/3)
      const midpoint = grid.vertices[j].map((v,k)=>(v+grid.vertices[j+5][k])/2)
      assert.deepEqual(midpoint,[145+50*(local%3),95+50*Math.floor(local/3)])
    }
  }
})

test('short losses, spurious faces and warnings do not flicker the overlays',()=>{
  const guides = new GuideFilter()
  const f=face('F'), r=face('R',145), uncertain=face('F',0,true)
  assert.equal(guides.update([f],0).length,1)
  const flash = guides.update([uncertain,r],60)
  assert.equal(flash.length,1)
  assert.deepEqual(flash[0].bad,[])
  assert.equal(guides.update([f],120).length,1)
  guides.update([uncertain,r],280)
  const blocked = guides.update([uncertain,r],400)
  assert.equal(blocked.length,2)
  assert.deepEqual(blocked[0].bad,[0])
  assert.equal(guides.update([f],480).length,2)
  const recovered = guides.update([f],610)
  assert.equal(recovered.length,1)
  assert.deepEqual(recovered[0].bad,[])
  guides.clear()
  assert.equal(guides.update([r],680).length,1)
})

test('guidance changes only for sustained conditions and clears on reset',()=>{
  const status = new StableText()
  for (let i=0;i<12;i++) assert.equal(status.update(i%2?'hold':'covered',i*75,250),'')
  assert.equal(status.update('hold',1100,250),'hold')
  assert.equal(status.update('covered',1150,250),'hold')
  assert.equal(status.update('hold',1230,250),'hold')
  status.reset()
  assert.equal(status.update('covered',1390,250),'')
})
