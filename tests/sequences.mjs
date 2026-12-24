import Cube from '../vendor/cube.js'
import cv from '../vendor/opencv.js'
import {cameraPoint,distance,facePoint,multiply,rotationMatrix} from '../src/geometry.mjs'
import {hsv,label} from '../src/colors.mjs'
import {palette,photograph,rasterize} from './frames.mjs'

globalThis.Cube=Cube
const {layouts,face} = await import('../src/model.mjs')
if (!cv.Mat) await new Promise(resolve=>{cv.onRuntimeInitialized=resolve})
export {cv,Cube}

export const scramble = new Cube().move("R U F' L D2 B R' U R2 B' L F").asString()
const solved = new Cube().asString()
const warm = {U:[219,185,137],R:[181,9,17],F:[20,57,99],D:[225,183,9],L:[203,64,7],B:[40,153,46]}
const dim = {U:[151,144,135],R:[152,14,20],F:[10,45,120],D:[165,148,22],L:[161,69,9],B:[11,121,48]}
const pan = direction=>(i,t)=>({offset:[direction*210*t,0],size:166,yaw:direction*.08,tilt:.05,roll:.03*Math.sin(i/4)})
export const scenes = {
  still:()=>({yaw:-.61,tilt:.49,size:166,roll:-.15}),
  front:i=>({yaw:-.06-.18*Math.sin(i/7),tilt:.1*Math.sin(i/5),roll:.28*Math.sin(i/6),size:158+17*Math.sin(i/8)}),
  sweep:i=>({yaw:-.02-i*.06,tilt:.31+.22*Math.sin(i/5),roll:-.15-.18*Math.sin(i/4),size:156}),
  fast:i=>({yaw:-.08-i*.114,tilt:.46+.2*Math.cos(i/5),roll:.2*Math.sin(i/4),size:150}),
  roll:i=>({yaw:-.70,tilt:.55,roll:i*.122,size:168}),
  zoom:i=>({yaw:-.69,tilt:.51,size:180-85*Math.cos(i/5),roll:.17*Math.cos(i/5)}),
  seams:i=>({yaw:-.62-.18*Math.sin(i/6),tilt:.42+.15*Math.cos(i/5),roll:i*.026,size:159,colors:warm,gap:.018,blur:1.13}),
  dim:i=>({yaw:-.7,tilt:.59,roll:.3*Math.sin(i/4),size:144+16*Math.sin(i/10),colors:dim,blur:1.3,gap:.055}),
  solved:i=>({yaw:-.5+.29*Math.cos(i/6),tilt:.46,roll:.07*i,size:161,gap:.026,state:solved}),
  hand:i=>({yaw:-.73,tilt:.56,roll:.19*Math.sin(i/3),size:147,cover:i>3 && i<24 ? 3+((i>>2)%3) : undefined}),
  right:pan(1),
  left:pan(-1),
  bottom:(i,t)=>({offset:[0,157*t],yaw:-.58,tilt:.54,roll:.02,size:180}),
  top:(i,t)=>({offset:[13,-151*t],yaw:-.07,tilt:-.10,size:160}),
  corner:(i,t)=>({offset:[177*t,113*t],yaw:-.70,tilt:.43,roll:-.12,size:166})
}

export function* sequence(scene,count=28) {
  for (let i=0;i<count;i++) {
    const {state=scramble,cover,blur,...options} = scene(i,Math.sin(Math.PI*i/(count-1)))
    const frame = photograph(state,options)
    if (cover!==undefined) {
      const tile = frame.polygons[frame.visible.indexOf('R')*10+1+cover]
      frame.polygons.push({...tile,color:[173,102,76]})
    }
    const image = rasterize(cv,frame)
    if (blur) {
      const mat=cv.matFromImageData(image)
      cv.GaussianBlur(mat,mat,new cv.Size(7,7),blur)
      image.data.set(mat.data)
      mat.delete()
    }
    yield {image,frame,state,now:i*40,cover}
  }
}

// The detector may choose any front side on acquisition. Resolve that
// symmetry using geometry alone, then independently check the colors.
const axes = layouts.map(({mapping,rotation})=>({mapping,transform:rotationMatrix(rotation)}))
export function measure(reading,{frame,state,cover}) {
  let angle=Infinity, mapping, basis
  for (const option of axes) {
    const alignment = multiply(reading.lens.basis,option.transform)
    const delta = distance(alignment,frame.basis)
    if (delta<angle) {
      angle=delta
      mapping=option.mapping
      basis=alignment
    }
  }
  const lens = {...reading.lens,basis}
  let error=0,wrong=0,hidden=0,sampled=0
  for (const {side,samples,uncertain} of reading.views) {
    const {slot,inverse} = mapping[side]
    const expected = face(state,slot)
    for (const [i,j] of inverse.entries()) {
      const p = facePoint(slot,(i%3-1)/3,(Math.floor(i/3)-1)/3)
      const [x,y] = frame.project(p)
      const [a,b] = cameraPoint(lens,p)
      const outside = x<0 || y<0 || x>=frame.width || y>=frame.height
      if (!outside) error=Math.max(error,Math.hypot(x-a,y-b))
      if (uncertain.includes(j)) continue
      sampled++
      if (outside || (slot==='R' && i===cover)) hidden++
      if (!frame.visible.includes(slot) || label(hsv(samples[j]))!==label(hsv(palette[expected[i]]))) wrong++
    }
  }
  return {angle,error,wrong,hidden,sampled}
}
