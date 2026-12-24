import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import cv from '../vendor/opencv.js'
import {detect} from '../src/detect.mjs'
import {hsv, label} from '../src/colors.mjs'
import {distance, multiply, rotationMatrix} from '../src/geometry.mjs'
import {palette, photograph, rasterize} from './frames.mjs'

globalThis.Cube=Cube
const {Session} = await import('../src/session.mjs')
const {face,pose,rotate} = await import('../src/model.mjs')
const scramble = "R U F' L D2 B R' U R2 B' L F"
const corner = {size:165,yaw:-.78,tilt:.55,roll:-.23}
if (!cv.Mat) await new Promise(resolve=>{cv.onRuntimeInitialized=resolve})

function scan(session,cube,options={},occluded=[]) {
  const frame = photograph(cube.asString(),options)
  for (const [side,i] of occluded) {
    const sticker = frame.polygons[frame.visible.indexOf(side)*10+1+i]
    frame.polygons.push({...sticker,color:[173,102,76]})
  }
  const reading = detect(cv,rasterize(cv,frame))
  assert.ok(!reading.missing,'no grid at '+JSON.stringify(options))
  const located = session.locate(reading.views.map(v=>({...v,samples:v.samples.map(hsv)})),reading.orientation)
  assert.ok(located,'conflicting centers at '+JSON.stringify(options))
  const result = session.accept(located)
  return {frame,reading,located,result}
}

test('two opposite three-face views reconstruct the scramble without a forced return',() => {
  const cube=new Cube().move(scramble)
  const session=new Session()
  const first=scan(session,cube,corner)
  assert.equal(session.count,3)
  assert.deepEqual(session.centers,{U:'white',R:'red',F:'blue',D:'yellow',L:'orange',B:'green'})
  for (const i of [31,40,49]) {
    assert.equal(session.inferred[i],true)
    assert.equal(session.samples[i],null)
  }
  assert.ok(distance(first.located.orientation,first.frame.basis)<.08)
  const basis = multiply(first.frame.basis,rotationMatrix("y2 z'"))
  const second=scan(session,cube,{basis,size:165})
  assert.equal(second.located.parts.length,3)
  assert.ok(distance(second.located.orientation,basis)<.08)
  assert.equal(session.count,6)
  assert.ok(session.live)
  assert.equal(session.tracker.state,cube.asString())
})

test('a guide cannot span the seam when both side faces look equally wide',()=>{
  const cube = new Cube().move(scramble)
  const session = new Session()
  const first = scan(session,cube,corner)
  scan(session,cube,{basis:multiply(first.frame.basis,rotationMatrix("y2 z'")),size:165})
  for (const step of [17,18,19]) {
    const {frame,located,result} = scan(session,cube,{size:165,yaw:-step*Math.PI/72,roll:.06})
    assert.deepEqual(located.parts.map(v=>v.slot).sort(),['F','R'])
    assert.ok(distance(frame.basis,located.orientation)<.08)
    assert.equal(result.changed,false)
    assert.equal(session.tracker.state,cube.asString())
  }
})

test('partly hidden third face contributes visible cells without overwriting saved faces',() => {
  const cube=new Cube().move(scramble)
  const session=new Session()
  const view=scan(session,cube,corner,[['R',2],['R',5]])
  assert.equal(view.located.parts.length,3)
  assert.equal(session.count,2)
  const held = structuredClone(session.scans)
  assert.equal(session.observed.filter(Boolean).length,25)
  assert.ok(session.inferred.some(Boolean))
  session.stickers.forEach((color,i)=>{
    if (color!=='blank') assert.equal(color,session.centers[cube.asString()[i]])
  })
  scan(session,cube,corner,[['R',0]])
  assert.equal(session.count,3)
  assert.deepEqual(session.scans.F,held.F)
  assert.deepEqual(session.scans.U,held.U)
  scan(session,cube.clone().move('U'),corner)
  assert.deepEqual(session.scans.F,held.F)
  assert.deepEqual(session.scans.U,held.U)
})

test('joint sightings keep the pose through a roll and resolve visible turns with a hidden center',() => {
  const cube=new Cube().move(scramble)
  const session=new Session()
  const {frame}=scan(session,cube,corner)
  scan(session,cube,{size:165,basis:multiply(frame.basis,rotationMatrix("y2 z'"))})
  const angled=scan(session,cube,{...corner,roll:.41})
  assert.ok(distance(angled.frame.basis,angled.located.orientation)<.09)
  assert.equal(angled.result.changed,false)
  cube.move('R')
  const result=scan(session,cube,corner,[['R',4]])
  assert.equal(result.located.parts.length,3)
  assert.equal(result.result.changed,true)
  assert.equal(session.tracker.state,cube.asString())
  assert.equal(session.live,true)
})

test('small and large stickerless cubes with a changed row remain on the same side',() => {
  const cube=new Cube().move('U')
  const session=new Session()
  for (const size of [125,165,200]) {
    const result=scan(session,cube,{size,gap:.021})
    assert.ok(Math.abs(result.reading.size-size/360)<.025)
    assert.ok(distance(result.frame.basis,result.located.orientation)<.10)
    assert.equal(session.count,1)
  }
  const pair=scan(session,cube,{size:165,yaw:-.7,tilt:.04,roll:.07,gap:.021})
  assert.equal(pair.located.parts.length,2)
  assert.equal(session.count,2)
})

test('dim blurred corner with a covered tile prioritizes complete planes over a fragment',() => {
  const colors = {U:[192,187,174],R:[203,20,36],F:[15,59,130],D:[205,206,15],L:[220,76,9],B:[16,154,50]}
  const cube = new Cube().move('U')
  const frame=photograph(cube.asString(),{size:130,yaw:-.67,tilt:.54,roll:.2,gap:.085,colors})
  const tile=frame.polygons[frame.visible.indexOf('F')*10+4]
  const center=tile.points.reduce((p,q)=>p.map((x,k)=>x+q[k]/tile.points.length),[0,0])
  const points=Array.from({length:24},(_,i)=>[center[0]+Math.cos(i*Math.PI/12)*31.2-8.58,
                                             center[1]+Math.sin(i*Math.PI/12)*27.3])
  frame.polygons.push({color:[176,108,85],points})
  const image=rasterize(cv,frame)
  const input=cv.matFromImageData(image)
  cv.GaussianBlur(input,input,new cv.Size(7,7),1.25)
  image.data.set(input.data)
  input.delete()
  const result=detect(cv,image)
  assert.equal(result.views.length,3)
  const session=new Session()
  const located=session.locate(result.views.map(v=>({...v,samples:v.samples.map(hsv)})),result.orientation)
  assert.ok(distance(frame.basis,located.orientation)<.13)
  assert.ok(located.parts.some(p=>p.bad.includes(3)))
  session.accept(located)
  assert.equal(session.count,2)
})

test('a hidden center can be deduced without completing the scan of its face',()=>{
  const cube = new Cube().move(scramble)
  const session = new Session()
  scan(session,cube,corner,[['R',4]])
  assert.equal(session.count,2)
  assert.equal(session.names.R,undefined)
  assert.equal(session.observed.filter(Boolean).length,26)
  assert.equal(session.centers.R,'red')
  assert.equal(session.inferred[13],true)
  scan(session,cube,corner,[['R',1]])
  assert.equal(session.count,3)
  assert.equal(session.names.R,'red')
  assert.equal(session.inferred[13],false)
})

test('one clear center anchors all three joined grids without inventing camera evidence',()=>{
  const cube = new Cube().move(scramble)
  const session = new Session()
  const held = scan(session,cube,corner,[['R',4],['U',4]])
  assert.equal(held.located.parts.length,3)
  assert.equal(session.count,1)
  assert.equal(session.observed.filter(Boolean).length,25)
  assert.equal(session.samples[4],null)
  assert.equal(session.samples[13],null)
  scan(session,cube,corner)
  assert.equal(session.count,3)
  assert.deepEqual(session.centers,{U:'white',R:'red',F:'blue',D:'yellow',L:'orange',B:'green'})
})

// Cream whites, soft seams and large blocks of the same color made a
// two-column strip compete with the full face as the cube moved slightly.
const warm = {U:[219,185,137],R:[181,9,17],F:[20,57,99],D:[225,183,9],L:[203,64,7],B:[40,153,46]}
function indoorFrame(cube,options) {
  const frame = photograph(cube.asString(),{colors:warm,shift:[0,1],...options})
  const image = rasterize(cv,frame)
  const mat = cv.matFromImageData(image)
  if (cube.asString()[22]==='U') cv.circle(mat,new cv.Point(230,181),7,new cv.Scalar(28,63,104,255),3)
  cv.GaussianBlur(mat,mat,new cv.Size(7,7),1.18)
  image.data.set(mat.data)
  mat.delete()
  return {frame,reading:detect(cv,image)}
}

function indoorView(cube,gap,step) {
  const {frame,reading} = indoorFrame(cube,{
    gap,size:146+step,roll:(step-4)*.067,tilt:.06*Math.cos(step),yaw:.048*Math.sin(step*1.4)
  })
  assert.equal(reading.views?.length,1)
  assert.deepEqual(reading.views[0].uncertain,[])
  assert.ok(distance(reading.orientation,frame.basis)<.16,'spurious tilt on a nearly flat face')
  return reading
}

test('a blue strip stays part of the same grid throughout a gentle roll',()=>{
  const cube = new Cube().move('F L')
  for (let step=0;step<9;step++) {
    const {views} = indoorView(cube,.043,step)
    assert.deepEqual(views[0].samples.map(c=>label(hsv(c))),
      ['white','blue','blue','white','blue','blue','orange','blue','blue'])
  }
})

test('warm light and a center logo still yield the correct six-face position',()=>{
  const cube = new Cube().move('F L')
  for (const gap of [.012,.043]) {
    const session = new Session()
    for (const f of 'FRBLUD') {
      const {views,orientation} = indoorView(cube.clone().move(pose[f]),gap,7)
      const located = session.locate(views.map(v=>({...v,samples:v.samples.map(hsv)})),orientation)
      assert.equal(located.parts[0].slot,f)
      session.accept(located)
    }
    assert.ok(session.live)
    assert.equal(session.tracker.state,cube.asString())
  }
})

const bright = {W:[217,226,221],Y:[139,221,0],O:[253,88,3],R:[232,5,25],G:[0,202,65],B:[6,87,208]}
function tabletop(state,options) {
  const frame = photograph(state,{colors:bright,shift:[-20,-10],...options})
  const image = rasterize(cv,frame,[113,72,35])
  const mat = cv.matFromImageData(image)
  cv.GaussianBlur(mat,mat,new cv.Size(7,7),1.28)
  image.data.set(mat.data)
  mat.delete()
  return detect(cv,image).views
}

test('lime-tinted yellow and green remain distinct on a small cube against dark wood',()=>{
  assert.equal(label(hsv(bright.Y)),'yellow')
  assert.equal(label([111,.83,164]),'green')
  for (const grid of ['WBRWBYRGG','RRGWOYWOY','YOOBWGBRW']) {
    const views=tabletop('W'.repeat(18)+grid+'W'.repeat(27),{size:169,gap:.018,roll:-.04})
    assert.equal(views?.length,1)
    assert.deepEqual(views[0].uncertain,[])
    assert.equal(views[0].samples.map(c=>label(hsv(c))[0].toUpperCase()).join(''),grid)
  }
})

test('a shallow tilt can align one end of the shared edge with the silhouette',()=>{
  const state = 'BRGBYGGOB'+'YWWORYYRB'+'WBRWBYRGG'+'YOOBWGBRW'+'WWROORYYG'+'OBOGGWRYO'
  for (const roll of [-.15,-.04,.025,.1]) {
    const views=tabletop(state,{size:181,yaw:-.79,tilt:-.20,roll,gap:.018})
    assert.equal(views?.length,2)
    const grids = views.map(v=>v.samples.map(c=>label(hsv(c))[0].toUpperCase()).join(''))
    assert.deepEqual(grids.sort(),['WBRWBYRGG','YWWORYYRB'])
    assert.ok(views.every(v=>!v.uncertain.length))
  }
})

test('a tilt from two blue columns to a corner does not slide the grid onto a neighbor',()=>{
  const cube = new Cube().move('F L')
  const session = new Session()
  for (const f of 'FRBLUD') {
    session.observe([...face(cube.asString(),f)].map(c=>hsv(warm[c])))
  }
  assert.ok(session.live)
  for (const t of [0,.5,.75,.85,.9,.95,1]) {
    const {frame,reading} = indoorFrame(cube,{size:168,gap:.043,yaw:-.78*t,tilt:.55*t,roll:-.21*t})
    const located = session.locate(reading.views.map(v=>({...v,samples:v.samples.map(hsv)})),reading.orientation)
    assert.ok(distance(frame.basis,located.orientation)<.20,'incorrect pose during tilt at '+t)
    for (const part of located.parts) {
      const expected = face(cube.asString(),part.slot)
      assert.ok(part.canonical.every((c,i)=>c==='?' || c===expected[i]),'shifted grid at '+t)
    }
    session.follow(located)
  }
})

test('a small grid well outside the guide cannot pull the replica into the background',()=>{
  const state = new Cube().asString()
  const read = shift=>detect(cv,rasterize(cv,photograph(state,{size:104,shift})))
  assert.equal(read([0,0]).views?.length,1)
  assert.equal(read([-165,0]).missing,true)
})

test('a one- or two-tile-wide blue band is never a face, even with seams and blur',()=>{
  for (const columns of [1,2,3]) for (const j of [2,4,6]) for (const sideways of [0,Math.PI/2]) {
    const frame = photograph(new Cube().asString(),{
      size:154+j-5,gap:.08,colors:warm,shift:[0,1],
      roll:(j-6)*.125+sideways,yaw:.098*Math.sin(j*1.4),tilt:.08*Math.cos(j)
    })
    const border = frame.polygons.shift()
    const [a,b,c,d] = border.points
    const end = (u,v)=>u.map((x,i)=>x+(v[i]-x)*columns/3)
    border.points = [a,end(a,b),end(d,c),d]
    frame.polygons = [border,...frame.polygons.filter((_,i)=>i%3<columns)]
    const image = rasterize(cv,frame)
    const mat = cv.matFromImageData(image)
    cv.GaussianBlur(mat,mat,new cv.Size(7,7),1.23)
    image.data.set(mat.data)
    mat.delete()
    const result = detect(cv,image)
    if (columns<3) assert.ok(result.missing,'false grid on '+columns+' columns at '+j)
    else {
      assert.equal(result.views?.length,1)
      assert.ok(result.views[0].samples.every(c=>label(hsv(c))==='blue'))
      // A solid blue face has four indistinguishable upright corners.
      const pose = sideways ? multiply(result.orientation,rotationMatrix("z'")) : result.orientation
      assert.ok(distance(pose,frame.basis)<.18)
    }
  }
})

test('a white center with a logo and a blue column uses the entire mixed grid',()=>{
  const state = [...new Cube().asString()]
  state.splice(18,9,...'URFBUFBLF')
  const cube = {asString:()=>state.join('')}
  for (const gap of [.012,.043,.08]) for (const roll of [-.32,.05,.42]) {
    const {frame,reading} = indoorFrame(cube,{size:155,gap,roll,yaw:.06,tilt:.027})
    assert.equal(reading.views?.length,1)
    assert.ok(distance(frame.basis,reading.orientation)<.16)
    assert.deepEqual(reading.views[0].samples.map(c=>label(hsv(c))),
      ['white','red','blue','green','white','blue','green','orange','blue'])
  }
})

test('the outside outline recovers narrow seams on two and three adjacent faces',()=>{
  const sides = {F:'URFBUFBLF',R:'DLBDLUDLU',D:'UFRUFDLFL'}
  const state = [...'URFDLB'].map(f=>sides[f] || '?'.repeat(9)).join('')
  for (const [yaw,tilt,size,colors] of [
    [-.57,-.08,130,palette],[-.57,-.08,166,warm],[-.74,-.53,166,warm]
  ]) for (const roll of [-.12,.08]) {
    const frame = photograph(state,{yaw,tilt,size,colors,roll,gap:.021})
    const sticker = frame.polygons[10*frame.visible.indexOf('F')+5]
    const center = sticker.points.reduce((p,q)=>p.map((x,k)=>x+q[k]/sticker.points.length),[0,0])
    const image = rasterize(cv,frame)
    const mat = cv.matFromImageData(image)
    cv.circle(mat,new cv.Point(...center.map(Math.round)),Math.round(size*.051),new cv.Scalar(28,63,104,255),3)
    cv.GaussianBlur(mat,mat,new cv.Size(7,7),1.16)
    image.data.set(mat.data)
    mat.delete()
    const result = detect(cv,image)
    assert.equal(result.views?.length,frame.visible.length)
    const remaining = new Set(frame.visible)
    for (const {samples,uncertain} of result.views) {
      assert.ok(uncertain.length<=2)
      const cells = samples.map(c=>label(hsv(c)))
      const match = [...remaining].find(f=>[0,1,2,3].some(turns=>
        rotate([...sides[f]],turns).every((c,i)=>uncertain.includes(i) || cells[i]===label(hsv(colors[c])))))
      assert.ok(match,'grid covers a real face in the correct order')
      remaining.delete(match)
    }
  }
})
