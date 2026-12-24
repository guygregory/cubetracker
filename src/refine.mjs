import {apply,clamp,facePoint,corners,cameraPoint,multiply,rotate,unit} from './geometry.mjs'
import {squareMap} from './grid.mjs'

// Search perpendicular to a projected grid line. Look for the middle of
// a dark groove or a transition between two colors on a stickerless cube.
function seam({width,height,data},x,y,u,v,r) {
  if (r<3 || x-r*Math.abs(u)<0 || y-r*Math.abs(v)<0 ||
      x+r*Math.abs(u)>width-1 || y+r*Math.abs(v)>height-1) return
  const at = t=>(Math.round(x+u*t)+width*Math.round(y+v*t))*4
  const brightness = i=>Math.max(data[i],data[i+1],data[i+2])
  const a = at(-r), b = at(r)
  let low = Math.min(brightness(a),brightness(b)), k = 0
  for (let t=1-r;t<r;t++) {
    const value = brightness(at(t))
    if (value<low) { low=value; k=t }
  }
  if (Math.min(brightness(a),brightness(b))-low>12) {
    const edge = (end,d)=>{
      const threshold=(brightness(end)+low)*.5
      for (let t=k+d;d*t<=r;t+=d) {
        if (brightness(at(t))>=threshold) return t-d*.5
      }
    }
    const left=edge(a,-1), right=edge(b,1)
    if (right-left<1.3*r) return (left+right)*.5
  } else {
    let channel = 0
    for (let i=1;i<3;i++) if (Math.abs(data[a+i]-data[b+i])>Math.abs(data[a+channel]-data[b+channel])) channel = i
    const delta = data[b+channel]-data[a+channel]
    if (Math.abs(delta)<45) return
    for (let t=1-r;t<=r;t++) if ((data[at(t)+channel]-data[a+channel])/delta>=.5) return t-.5
  }
}

// Each observed seam constrains motion only in the direction across it.
// Fit a small rigid correction to the tracked pose, all faces together.
export function refine(cv,image,lens,sides) {
  const {basis,origin:[ox,oy,oz],focal} = lens
  const size = focal/oz
  const system = new Float64Array(49), target = new Float64Array(7)
  let hits = 0
  for (const side of sides) {
    const at = squareMap(corners[side].map(p=>cameraPoint(lens,p)))
    for (const vertical of [true,false]) for (const i of [1,2]) {
      const uv = (a,b)=>vertical?[a,b]:[b,a]
      const point = (t,j=i)=>at(...uv(j,t))
      const [ax,ay]=point(0), [bx,by]=point(3)
      const length = Math.hypot(ax-bx,ay-by)
      const u=(ay-by)/length, v=(bx-ax)/length
      for (let j=0;j<9;j++) {
        const t=Math.floor(j/3)+.24+.26*(j%3)
        const [x,y]=point(t), [x2,y2]=point(t,i+.28)
        const radius = Math.min(15,Math.round(Math.abs((x2-x)*u+(y2-y)*v)))
        const shift = seam(image,x,y,u,v,radius)
        if (shift==null || Math.abs(shift)>.78*radius) continue
        const [s,w]=uv(i,t)
        const [a,b,c] = apply(basis,facePoint(side,s/3-.5,w/3-.5))
        const z = oz-c, k = oz/z
        const h = (u*(a+ox)-v*(b+oy))/z
        // Project the derivatives of translation and a small rotation
        // onto the line normal. With multiple faces, perspective also
        // constrains focal length. Scale depth with it to preserve size.
        const row = [u,-v,-h, b*h+c*v,c*u-a*h,-a*v-b*u, sides.length>1 ? -c*h : 0]
        // Downweight mismatches such as the edge of a moving finger.
        const weight = k/(1+(shift/2)**2)
        for (let m=0;m<7;m++) {
          const coeff = row[m]*weight
          for (let n=0;n<7;n++) system[m*7+n]+=coeff*k*row[n]
          target[m]+=coeff*shift/size
        }
        hits++
      }
    }
  }
  if (hits<12) return lens
  // Damping keeps poorly observed directions close to the flow estimate.
  for (let i=0;i<6;i++) system[8*i]+=.23
  system[48]+=.09
  const matrix = cv.matFromArray(7,7,cv.CV_64F,system)
  const rhs = cv.matFromArray(7,1,cv.CV_64F,target), out = new cv.Mat()
  try {
    if (!cv.solve(matrix,rhs,out,cv.DECOMP_CHOLESKY)) return lens
    const [x,y,z,rx,ry,rz,df] = out.data64F
    const axis = [rx,ry,rz]
    const angle = Math.hypot(...axis)
    if (!(angle<.08 && Math.hypot(x,y,z)<.09)) return lens
    const next = clamp(focal*(1+clamp(df,-.065,.065)),.8*image.width,1.8*image.width)
    return {...lens,basis:multiply(rotate(unit(axis),angle),basis),
      origin:[ox+x,oy+y,oz*next/focal+z],focal:next}
  } finally {
    matrix.delete()
    rhs.delete()
    out.delete()
  }
}
