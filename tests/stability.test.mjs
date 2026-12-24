import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import {distance,identity,multiply,rotate,rotationMatrix,transpose} from '../src/geometry.mjs'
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

test('confirmed optical motion responds on the next frame while small shakes stay damped',()=>{
  const motion = new MotionFilter()
  motion.update(sample(),0)
  motion.update(sample(),80)
  const tracked = (a,size)=>({...sample(a,size),tracked:true})
  for (let i=1;i<=12;i++) {
    const sign = i%2 ? -1 : 1
    const pose = motion.update(tracked(.03*sign,.45+.005*sign),80+i*33)
    assert.ok(distance(identity,pose.orientation)<.011)
    assert.ok(Math.abs(pose.size-.45)<.002)
  }
  const target = tracked(.23,.485)
  const turned = motion.update(target,509)
  assert.ok(distance(turned.orientation,target.orientation)<.06)
  assert.ok(Math.abs(turned.size-target.size)<.01)
  // Even with a tracked flag, a sudden quarter turn needs confirmation.
  assert.equal(motion.update(tracked(1.8,.485),542),undefined)
})

test('lens noise leaves a held pose alone while a sustained focal change settles',()=>{
  const motion = new MotionFilter()
  const frame = sample()
  motion.update(frame,0)
  const held = motion.update(frame,80)
  for (let i=1;i<=12;i++) {
    const next = motion.update({...frame,tracked:true,focal:1.5+.001*Math.sin(i)},80+33*i)
    assert.equal(next.orientation,held.orientation)
    assert.equal(next.focal,held.focal)
    assert.equal(next.size,held.size)
  }
  let updated
  for (let i=1;i<=18;i++) updated = motion.update({...frame,tracked:true,focal:1.8},480+33*i)
  assert.ok(Math.abs(updated.focal-1.8)<.003)
})

const face = (slot,bad=false) => ({
  slot,canonical:[...(bad?'?FFFFFFFF':'FFFFFFFFF')]
})
const angled = rotate(identity[1],-.65)
const lens = (basis=angled,x=0)=>({basis,origin:[x,0,4],focal:525,width:390,height:290})
const frame = (parts,rotation='')=>({parts,rotation})

test('leading face changes and motion keep the filtered grids joined on the same edge',()=>{
  const guides = new GuideFilter()
  const f=face('F'),r=face('R')
  const first = guides.update(frame([f,r]),lens(),0)
  const turned = multiply(angled,transpose(rotationMatrix('y')))
  const stable = guides.update(frame([r,f],'y'),lens(turned),75)
  assert.deepEqual(stable,first)
  const shifted = guides.update(frame([f,r]),lens(angled,.012),115)
  const movement = shifted[0].vertices[0][0]-first[0].vertices[0][0]
  assert.ok(movement>0 && movement<1)
  for (let i=0;i<4;i++) {
    assert.deepEqual(shifted[0].vertices[i*4+3],shifted[1].vertices[i*4])
  }
  assert.equal(guides.update(frame([f]),lens(angled,.35),155).length,1)
})

test('a refined focal length and depth are smoothed together on a stationary grid',()=>{
  const guides = new GuideFilter()
  const kept = {...frame([face('F')]),tracked:true}
  const prior = lens(identity)
  const current = {...prior,origin:[0,0,4.06],focal:550}
  const [initial] = guides.update(kept,prior,0)
  const [next] = guides.update(kept,current,33)
  const x = next.vertices[0][0]
  assert.ok(x<initial.vertices[0][0])
  assert.ok(x>prior.width/2-current.focal/(2*(current.origin[2]-.5)))
})

test('warning polygons cover the right stickers in all 24 cube orientations',()=>{
  for (const {mapping,rotation} of layouts) {
    const {slot,inverse} = mapping.F
    const guides = new GuideFilter()
    const [grid] = guides.update(frame([face(slot)],rotation),lens(identity),0)
    for (const [i,local] of inverse.entries()) {
      const j = i+Math.floor(i/3)
      const midpoint = grid.vertices[j].map((v,k)=>Math.round((v+grid.vertices[j+5][k])/2))
      assert.deepEqual(midpoint,[145+50*(local%3),95+50*Math.floor(local/3)])
    }
  }
})

test('short losses, spurious faces and warnings do not flicker the overlays',()=>{
  const guides = new GuideFilter()
  const f=face('F'), r=face('R'), uncertain=face('F',true)
  const update = (parts,now)=>guides.update(frame(parts),lens(),now)
  assert.equal(update([f],0).length,1)
  const flash = update([uncertain,r],60)
  assert.equal(flash.length,1)
  assert.deepEqual(flash[0].bad,[])
  assert.equal(update([f],120).length,1)
  update([uncertain,r],280)
  const blocked = update([uncertain,r],400)
  assert.equal(blocked.length,2)
  assert.deepEqual(blocked[0].bad,[0])
  assert.equal(update([f],480).length,2)
  const recovered = update([f],610)
  assert.equal(recovered.length,1)
  assert.deepEqual(recovered[0].bad,[])
  guides.clear()
  assert.equal(update([r],680).length,1)
})

test('the disputed sticker has a separate outline while a corner remains covered',()=>{
  const guides = new GuideFilter()
  const parts = [face('F',true)]
  const disputed = {...frame(parts),correction:{slot:'F',tile:5}}
  const [first] = guides.update(disputed,lens(),0)
  assert.equal(first.checking,null)
  const [steady] = guides.update(disputed,lens(),130)
  assert.equal(steady.checking,5)
  assert.deepEqual(steady.bad,[0])
  const [corrected] = guides.update(frame(parts),lens(),320)
  assert.equal(corrected.checking,null)
  assert.deepEqual(corrected.bad,[0])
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
