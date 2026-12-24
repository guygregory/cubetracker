import { test } from 'node:test'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import cv from '../vendor/opencv.js'
import {apply, corners, distance, frames, identity, interpolate, multiply, projectPoint, rotate, rotationMatrix, sides} from '../src/geometry.mjs'
import {adjoining,fitPose,projection} from '../src/pose.mjs'

if (!cv.Mat) await new Promise(resolve => { cv.onRuntimeInitialized = resolve })

test('camera rotations agree with Cube.js including roll and rear',() => {
  for (const base of ['', 'x', "x'", 'y', "y'", 'y2']) for (const roll of ['', 'z', "z'", 'z2']) {
    const rotation = (base+' '+roll).trim()
    const colors = new Cube().move(rotation).asString()
    for (const [i,f] of sides.entries()) {
      const source = colors[9*i+4]
      const axis = apply(rotationMatrix(rotation),frames[source][0])
      assert.ok(axis.every((n,j) => n===frames[f][0][j]))
    }
  }
})

test('solve a square-on view, two sides, or three faces at several distances',() => {
  const width = 460, height = 360
  const focal = width*1.18
  for (const [yaw,tilt,roll,visible] of [
    [0,0,0,'F'],[0,0,.42,'F'],[-.63,0,.08,'FR'],[.48,0,-.5,'FL'],
    [-.78,.55,-.23,'FUR'],[.58,-.57,.68,'FDL']
  ]) for (const size of [112,160,190]) {
    const basis = multiply(rotate(identity[2],roll),multiply(rotate(identity[0],tilt),rotate(identity[1],yaw)))
    const quad = side => corners[side].map(p => projectPoint(apply(basis,p),size,focal,width/2,height/2))
    const views = [{side:'F',quad:quad('F')}]
    for (const side of visible.slice(1)) {
      const q = quad(side)
      for (let i=0;i<4;i++) {
        const link = adjoining(views[0].quad,q)
        assert.equal(link.side,side)
        assert.deepEqual(link.quad,quad(side))
        q.push(q.shift())
      }
      views.push({side,quad:q})
    }
    const solved = fitPose(cv,views,width,height)
    assert.ok(solved,visible)
    assert.ok(distance(basis,solved.orientation)<.001)
    assert.ok(Math.abs(size/height-solved.size)<.0001)
    if (visible==='FUR') {
      const outline = views.map(({side,quad},i)=>({
        side,quad:quad.map((p,j)=>j===[1,2,0][i] ? null : p)
      }))
      const fit = fitPose(cv,outline,width,height)
      assert.ok(distance(basis,fit.orientation)<.001)
      const [front,up,right] = fit.projected
      assert.deepEqual(front.quad[1],up.quad[2])
      assert.deepEqual(front.quad[1],right.quad[0])
      assert.ok(front.quad[1].every((v,i)=>Math.abs(v-views[0].quad[1][i])<.01))
    }
  }
})
test('smooth rotations stay rigid across a half turn',() => {
  const end = rotationMatrix('y2')
  const half = interpolate(identity,end,.5)
  assert.ok(Math.abs(distance(identity,half)-Math.PI/2)<.0001)
  assert.ok(distance(multiply(half,half),end)<.0001)
})

globalThis.Cube = Cube
const {layouts,transition,turnPath} = await import('../src/model.mjs')
const {turn, facePoint, dot} = await import('../src/geometry.mjs')

test('a tracked square-on face keeps its roll whichever axis faces the camera',()=>{
  const lens = {width:460,height:360,origin:[0,0,3],focal:540}
  for (const {rotation} of layouts) {
    const rolled = multiply(rotate(identity[2],.39),rotationMatrix(rotation))
    const shake = multiply(rotate(identity[0],.05),rolled)
    const turn = multiply(rotate(identity[1],.42),rolled)
    assert.ok(distance(projection({...lens,basis:shake}).orientation,rolled)<1e-6)
    assert.ok(distance(projection({...lens,basis:turn}).orientation,turn)<1e-6)
  }
})

test('animated slabs end on Cube.js facelets for all 27 outer and middle-slice turns',() => {
  const before = new Cube().move("R U F' L D2 B R' U R2 B' L F").asString()
  for (const f of 'URFDLBMES') for (const suffix of ['',"'","2"]) {
    const move = f+suffix
    const change = transition(before,move)
    const {axis,layer,angle} = turn(move)
    const result = []
    for (let i=0;i<54;i++) {
      const side = sides[Math.floor(i/9)], j = i%9
      const [normal] = frames[side]
      const center = facePoint(side,(j%3-1)/3,(Math.floor(j/3)-1)/3,1/3)
      const active = Math.round(dot(center,axis)*3)===layer
      const movement = active ? rotate(axis,angle) : identity
      const end = multiply(rotationMatrix(change.correction),movement)
      const n = apply(end,normal), p = apply(end,center)
      const to = sides.findIndex(s=>dot(frames[s][0],n)>.99)
      const [,right,down] = frames[sides[to]]
      result[to*9+4+Math.round(dot(right,p)*3)+3*Math.round(dot(down,p)*3)] = before[i]
    }
    assert.equal(result.join(''),change.state,move)
    assert.equal(turnPath(before,change.state)[0].move,move)
  }
})

test('hidden two-turn catch-up plays both steps in order',() => {
  const before = new Cube().move("U B' D").asString()
  const after = Cube.fromString(before).move('B R').asString()
  assert.deepEqual(turnPath(before,after).map(s=>s.move),['B','R'])
})

test('cached facelet permutations match Cube.js for every pair of turns',()=>{
  const start = new Cube().move("U B' D L2 R U2 F' R2 D")
  const moves = [...'URFDLBMES'].flatMap(f=>['',"'",'2'].map(s=>f+s))
  const reference = (cube,move)=>{
    const next = cube.clone().move(move)
    const correction = 'MES'.includes(move[0]) ? next.upright() : ''
    return {next:next.move(correction),correction}
  }
  for (const first of moves) {
    const {next,correction} = reference(start,first)
    const step = transition(start.asString(),first)
    assert.equal(step.state,next.asString())
    assert.equal(step.correction,correction)
    for (const second of moves) {
      const expected = reference(next,second)
      const actual = transition(step.state,second)
      assert.equal(actual.state,expected.next.asString(),first+' '+second)
      assert.equal(actual.correction,expected.correction)
      // An equivalent shorter path is fine, including cancelling turns.
      const path = turnPath(start.asString(),actual.state)
      assert.ok(path.length<=2)
      const end = path.reduce((cube,s)=>reference(cube,s.move).next,start)
      assert.equal(end.asString(),actual.state,first+' '+second)
    }
  }
})
