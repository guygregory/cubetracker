import {apply, corners, dot, frames, identity, rotate, multiply, facePoint, projectPoint, sides} from '../src/geometry.mjs'

export const palette = {U:[246,245,242],R:[223,31,21],F:[18,85,214],D:[241,221,23],L:[247,117,11],B:[28,175,81]}

// A pinhole test camera. Painted fixtures use only the given facelets and
// geometry, not the detector, display drawing code or tracker predictions.
export function photograph(state,{width=460,height=360,size=170,yaw=0,tilt=0,roll=0,
  gap=.08,shift=[0,0],offset=[0,0],focal=width*1.18,basis,colors=palette}={}) {
  basis ??= multiply(rotate(identity[2],roll),multiply(rotate(identity[0],tilt),rotate(identity[1],yaw)))
  // Offset translates the physical cube parallel to the sensor. Shift
  // moves the principal point, as in a crop of an already captured image.
  const project = p => {
    const [x,y,z] = apply(basis,p)
    return projectPoint([x+offset[0]/size,y-offset[1]/size,z],size,focal,width/2+shift[0],height/2+shift[1])
  }
  const polygons = []
  const visible = []
  for (const [i,f] of sides.entries()) {
    if (dot(apply(basis,frames[f][0]),[-offset[0],offset[1],focal])<=size*.5) continue
    visible.push(f)
    polygons.push({color:[16,19,25],points:corners[f].map(project)})
    for (let j=0;j<9;j++) {
      const points = [], radius = j===4 ? .17 : .09
      const x=j%3-1, y=Math.floor(j/3)-1, margin=(1-gap)/2-radius
      for (let k=0;k<4;k++) for (let s=0;s<=4;s++) {
        const angle=(k+s/4)*Math.PI/2
        const u = x+(k===0 || k===3 ? margin : -margin)+radius*Math.cos(angle)
        const v = y+(k<=1 ? margin : -margin)+radius*Math.sin(angle)
        points.push(project(facePoint(f,u/3,v/3)))
      }
      polygons.push({color:colors[state[9*i+j]],points})
    }
  }
  return {polygons,basis,visible,width,height,size,project}
}

export function rasterize(cv,{polygons,width,height},background=[95,87,79]) {
  const mat = new cv.Mat(height,width,cv.CV_8UC4,new cv.Scalar(...background,255))
  try {
    for (const {points,color} of polygons) {
      const poly = cv.matFromArray(points.length,1,cv.CV_32SC2,points.flat().map(v=>Math.round(v*16)))
      cv.fillConvexPoly(mat,poly,new cv.Scalar(...color,255),cv.LINE_AA,4)
      poly.delete()
    }
    return {width,height,data:new Uint8ClampedArray(mat.data)}
  } finally { mat.delete() }
}
