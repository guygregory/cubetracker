import {test} from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import cv from '../vendor/opencv.js'
import {detect} from '../src/detect.mjs'
import {hsv} from '../src/colors.mjs'
import {distance, multiply, rotationMatrix} from '../src/geometry.mjs'
import {photograph, rasterize} from './frames.mjs'

globalThis.Cube=Cube
const {Session} = await import('../src/session.mjs')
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
  assert.equal(session.stickers.filter(c=>c!=='blank').length,25)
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

test('a hidden center is left blank until its own color is visible',()=>{
  const cube = new Cube().move(scramble)
  const session = new Session()
  scan(session,cube,corner,[['R',4]])
  assert.equal(session.count,2)
  assert.equal(session.names.R,undefined)
  assert.equal(session.stickers.filter(c=>c==='blank').length,28)
  scan(session,cube,corner,[['R',1]])
  assert.equal(session.count,3)
  assert.equal(session.names.R,'red')
})
