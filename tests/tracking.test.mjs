import assert from 'node:assert/strict'
import {test} from 'node:test'
import {VisionTracker} from '../src/track.mjs'
import {hsv,label} from '../src/colors.mjs'
import {detect} from '../src/detect.mjs'
import {read} from '../src/grid.mjs'
import {distance,facePoint} from '../src/geometry.mjs'
import {photograph,rasterize} from './frames.mjs'
import {Cube,cv,measure,scenes,scramble,sequence} from './sequences.mjs'

const {Session,SteadyViews} = await import('../src/session.mjs')

function exercise(scene,count=28) {
  const tracker = new VisionTracker(cv)
  const results = []
  try {
    for (const sample of sequence(scene,count)) {
      const reading = tracker.detect(sample.image,sample.now)
      const where = 'frame '+sample.now/40
      assert.ok(!reading.missing,where)
      const metrics = measure(reading,sample)
      assert.equal(metrics.wrong,0,'wrong color at '+where)
      assert.equal(metrics.hidden,0,'read hidden tile at '+where)
      assert.ok(metrics.sampled>=2,where)
      results.push({...metrics,reading})
    }
  } finally { tracker.clear() }
  return results
}

test('a changing front, roll and zoom keep the same physical axes without drift',()=>{
  for (const scene of [scenes.fast,scenes.roll,scenes.zoom]) {
    const results = exercise(scene)
    assert.ok(results.filter(m=>m.reading.tracked).length>=24)
    assert.ok(results.every(m=>m.angle<.09 && m.error<4))
    for (let i=1;i<results.length;i++) if (results[i].reading.tracked) {
      const a=results[i-1].reading.lens, b=results[i].reading.lens
      assert.ok(distance(a.basis,b.basis)<.23,'camera flipped while following a grid')
    }
  }
})

test('visible dividers on a cropped face support motion and mask the missing centers',()=>{
  let clipped=0, held=0
  for (const scene of [scenes.left,scenes.right,scenes.top,scenes.bottom,scenes.corner]) {
    const results = exercise(scene)
    assert.ok(results.every(m=>m.error<5))
    for (const {reading} of results) {
      if (reading.poseOnly) {
        assert.ok(reading.tracked)
        assert.ok(reading.views.every(v=>v.uncertain.includes(4)))
        held++
      }
      for (const v of reading.views) for (const tile of v.clipped) {
        assert.ok(v.uncertain.includes(tile))
        assert.deepEqual(v.samples[tile],[0,0,0])
        clipped++
      }
    }
    assert.ok(results.at(-1).reading.views.every(v=>!v.clipped.length))
  }
  assert.ok(clipped>200 && held>=3)
})

test('reacquisition with a row outside the frame never uses the pale background as stickers',()=>{
  for (const [offset,missing] of [
    [[0,-117],[0,1,2]], [[0,117],[6,7,8]], [[155,0],[2,5,8]], [[-155,0],[0,3,6]]
  ]) {
    const frame = photograph(scramble,{size:190,offset,yaw:.015,tilt:.02,roll:.03})
    const reading = detect(cv,rasterize(cv,frame,[169,142,101]))
    assert.equal(reading.views?.length,1,offset.join())
    assert.deepEqual(reading.views[0].clipped,missing)
    const metrics = measure(reading,{frame,state:scramble})
    assert.equal(metrics.wrong,0)
    assert.equal(metrics.hidden,0)
    assert.equal(metrics.sampled,6)
    assert.ok(metrics.error<3)
  }
})

test('a distant cube stays tracked while its grid contracts and expands again',()=>{
  const results = exercise(i=>({yaw:-.65,tilt:.51,size:65+60*Math.cos(i*Math.PI/27)**2,
    gap:.04,blur:1}))
  assert.ok(results.every(m=>m.error<3 && m.sampled>=9))
  assert.ok(results.slice(1).every(m=>m.reading.tracked))
})

test('a narrow side supports a broader grid with four stickers under a thumb',()=>{
  const frame = photograph(scramble,{yaw:-.57,tilt:.24,size:180,gap:.013})
  const thumb = [[-.66,-.10],[-.04,-.115],[.082,-.11],[.115,.065],[.08,.38],[-.12,.44],[-.72,.41]]
  frame.polygons.push({color:[173,102,76],points:thumb.map(([u,v])=>frame.project(facePoint('F',u,v)))})
  const reading = detect(cv,rasterize(cv,frame))
  assert.equal(reading.views?.length,2)
  const covered = reading.views.find(v=>v.uncertain.includes(4))
  assert.deepEqual(covered?.uncertain,[3,4,6,7])
  const metrics = measure(reading,{frame,state:scramble})
  assert.equal(metrics.sampled,14)
  assert.equal(metrics.wrong,0)
  assert.ok(metrics.error<3)
})

test('recessed crossings and a complete perimeter identify a solid face against a pale wall',()=>{
  const state = new Cube().asString()
  for (const [yaw,tilt,roll,size] of [[.27,-.35,-.93,161],[-.36,.07,-.58,124],[0,.35,-.67,118]]) {
    const frame = photograph(state,{yaw,tilt,roll,size,gap:.023})
    const image = rasterize(cv,frame,[225,214,195])
    const mat = cv.matFromImageData(image)
    cv.GaussianBlur(mat,mat,new cv.Size(7,7),1.23)
    image.data.set(mat.data)
    mat.delete()
    const result = detect(cv,image)
    assert.ok(result.views)
    const metrics = measure(result,{frame,state})
    assert.equal(metrics.wrong,0)
    assert.ok(metrics.sampled>=9 && metrics.error<3)
  }
})

test('a fast diagonal pan keeps the grid through both edges of the preview',()=>{
  const results = exercise(i=>({size:166,yaw:-.11,tilt:.1,
    offset:[214*Math.sin(i*.133),98*Math.sin(i*.173)],roll:.03*Math.cos(i*.107),
    gap:.032,blur:1.1}),80)
  assert.ok(results.filter(m=>m.reading.tracked).length>=75)
  assert.ok(results.some(m=>m.reading.views.some(v=>v.clipped.length>=3)))
  assert.ok(results.every(m=>m.error<6))
})

test('blue rims, cool white and dark orange are distinguishable through glare and shadows',()=>{
  const width=300, height=300
  const data=new Uint8ClampedArray(width*height*4)
  const patches=[
    [185,205,230],[185,205,230],[107,24,9],
    [93,64,10],[163,9,14],[255,77,0],
    [126,64,13],[31,143,51],[78,82,110]
  ]
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const i=Math.floor(x/100)+3*Math.floor(y/100)
    // The first patch is blue under a cool reflection. The white patch
    // next to it has the same center reading, with only one blue edge.
    const rim = Math.max(Math.abs(x%100-50),Math.abs(y%100-50))>=40
    const blue = (i===0 && rim) || (i===1 && x<109)
    data.set(blue ? [5,47,99] : patches[i],4*(y*width+x))
  }
  const quad=[[0,0],[300,0],[300,300],[0,300]]
  const view=read({width,height,data},{side:'F',quad})
  assert.deepEqual(view.uncertain,[6,8])
  assert.deepEqual(view.samples.slice(0,6).map(c=>label(hsv(c))),
    ['blue','white','orange','yellow','red','orange'])
})

test('a centerless frame can move guides but supplies no scan or turn evidence',()=>{
  const session = new Session()
  const tracker = new VisionTracker(cv)
  let prior, held=0
  for (const {image,now} of sequence(scenes.top)) {
    const reading = tracker.detect(image,now)
    const views = reading.views.map(v=>({...v,samples:v.samples.map(hsv)}))
    if (!reading.poseOnly) {
      prior=session.locate(views,reading.orientation)
      assert.ok(prior)
      session.follow(prior)
      if (!session.count) session.accept(prior)
    } else {
      assert.equal(session.locate(views,reading.orientation),null)
      const before = structuredClone(session.samples)
      const frame = session.continuation(views,reading.orientation,prior.rotation)
      assert.equal(frame.parts[0].slot,prior.parts[0].slot)
      assert.ok(frame.poseOnly)
      assert.ok(frame.parts[0].canonical.every(c=>!c || c==='?'))
      assert.equal(session.continuation(views,reading.orientation,undefined),undefined)
      const steady=new SteadyViews()
      assert.equal(steady.select(frame,now,false),undefined)
      const previous=session.orientation
      session.follow(frame)
      assert.equal(session.orientation,previous)
      assert.deepEqual(session.accept(frame),{uncertain:[4]})
      assert.deepEqual(session.samples,before)
      held++
    }
  }
  tracker.clear()
  assert.ok(held>0)
  assert.equal(session.count,1)
})

test('warm narrow seams, dim blur and a moving obstruction keep readable colors',()=>{
  for (const scene of [scenes.seams,scenes.dim,scenes.hand,scenes.solved]) {
    const results = exercise(scene)
    assert.ok(results.every(m=>m.error<8))
    assert.ok(results.reduce((n,m)=>n+m.sampled,0)>590)
  }
})

test('multiple grids refine the field of view for wide and long lenses',()=>{
  for (const focal of [398,712]) {
    const results = exercise(i=>({yaw:-.66,tilt:.53,size:163,roll:.04*i,focal}),24)
    const last = results.at(-1)
    assert.ok(Math.abs(last.reading.lens.focal-focal)<focal*.08)
    assert.ok(last.error<2 && last.angle<.04)
  }
})

test('holding a still pose never freezes the color samples or a moving layer',()=>{
  const tracker = new VisionTracker(cv)
  const options = {yaw:-.7,tilt:.53,size:159}
  const image = rasterize(cv,photograph(scramble,options))
  let frame
  for (let i=0;i<8;i++) frame=tracker.detect(image,i*40)
  const next = Cube.fromString(scramble).move('R').asString()
  const actual = photograph(next,options)
  const after = tracker.detect(rasterize(cv,actual),320)
  assert.ok(!after.missing && after.views.length===3)
  const metrics = measure(after,{frame:actual,state:next})
  assert.equal(metrics.wrong,0)
  assert.equal(metrics.sampled,27)
  assert.notDeepEqual(after.views.map(v=>v.samples.map(c=>label(hsv(c)))),
    frame.views.map(v=>v.samples.map(c=>label(hsv(c)))))
  tracker.clear()
})

test('a lost cube, isolated row, reset, camera resize or long pause breaks the track',()=>{
  const tracker=new VisionTracker(cv)
  const normal = rasterize(cv,photograph(scramble))
  assert.ok(!tracker.detect(normal,0).missing)
  assert.ok(tracker.detect(normal,40).tracked)
  const stripe=photograph(new Cube().asString())
  stripe.polygons=stripe.polygons.slice(4,7)
  assert.ok(tracker.detect(rasterize(cv,stripe),80).missing)
  assert.ok(!tracker.detect(normal,120).tracked)
  assert.ok(tracker.detect(normal,160).tracked)
  assert.ok(!tracker.detect(normal,1300).tracked)
  const larger = rasterize(cv,photograph(scramble,{width:512}))
  assert.ok(!tracker.detect(larger,1340).tracked)
  assert.ok(tracker.detect(larger,1380).tracked)
  tracker.clear()
  assert.ok(!tracker.detect(larger,1420).tracked)
  tracker.clear()
  tracker.clear()
})

test('a slow first solve can start a track, but a later interruption needs a new detection',()=>{
  const tracker = new VisionTracker(cv)
  const image = rasterize(cv,photograph(scramble))
  try {
    assert.ok(tracker.detect(image,0).views)
    assert.ok(tracker.detect(image,510).tracked)
    assert.ok(!tracker.detect(image,1020).tracked)
    assert.ok(!tracker.detect(image,2100).tracked)
  } finally { tracker.clear() }
})

test('a fast confirmation needs three consistent complete multi-face readings',()=>{
  const frame = {rotation:'',tracked:true,parts:['F','U'].map(slot=>({slot,bad:[],canonical:Array(9).fill(slot)}))}
  const steady = new SteadyViews()
  assert.equal(steady.select(frame,0,true),undefined)
  assert.equal(steady.select(frame,90,true),undefined)
  assert.ok(steady.select(frame,110,true))
  steady.clear()
  frame.parts[1].bad=[1]
  frame.parts[1].canonical[1]='?'
  for (const time of [0,50,100]) assert.equal(steady.select(frame,time,true),undefined)
  assert.ok(steady.select(frame,150,true))
})
