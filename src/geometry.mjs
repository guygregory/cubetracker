// Right-handed cube coordinates. +X is right, +Y is up, +Z faces the camera.
// Each face has an outward normal, a column direction and a row direction.
// Their order and the row-major sticker order match Cube.js.
const X = [1,0,0], Y = [0,1,0], Z = [0,0,1]
export const identity = [X,Y,Z]
export const scale = (a,s) => a.map(x => x*s)
export const add = (a,b) => a.map((x,i) => x+b[i])
export const sub = (a,b) => a.map((x,i) => x-b[i])
export const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2]
export const cross = ([a,b,c],[x,y,z]) => [b*z-c*y,c*x-a*z,a*y-b*x]
export const unit = v => scale(v,1/(Math.hypot(...v) || 1))
const neg = v => scale(v,-1)
export const frames = {
  U:[Y,X,Z], R:[X,neg(Z),neg(Y)], F:[Z,X,neg(Y)],
  D:[neg(Y),X,neg(Z)], L:[neg(X),Z,neg(Y)], B:[neg(Z),neg(X),neg(Y)]
}
export const sides = Object.keys(frames)
export function facePoint(side,u,v,depth=.5) {
  const [n,r,d] = frames[side]
  return add(scale(n,depth),add(scale(r,u),scale(d,v)))
}
export const corners = Object.fromEntries(sides.map(f =>
  [f,[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([u,v]) => facePoint(f,u,v))]))

// Matrices are stored as three columns. A camera rotation composes on the left.
export const apply = (m,v) => [0,1,2].map(i => m[0][i]*v[0]+m[1][i]*v[1]+m[2][i]*v[2])
export const multiply = (m,n) => n.map(v => apply(m,v))
export const transpose = m => [0,1,2].map(i => m.map(v => v[i]))
export const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v))
export function rotate(axis,radians) {
  const c = Math.cos(radians), s = Math.sin(radians)
  return identity.map(v => add(add(scale(v,c),scale(cross(axis,v),s)),scale(axis,dot(axis,v)*(1-c))))
}
export function distance(a,b) {
  const trace = dot(a[0],b[0])+dot(a[1],b[1])+dot(a[2],b[2])
  return Math.acos(clamp((trace-1)/2,-1,1))
}

// Spherical interpolation keeps the 3D body rigid even across a 180° rotation.
export function interpolate(a,b,t) {
  if (t >= 1) return b
  if (t <= 0) return a
  const angle = distance(a,b)
  if (angle < .0001) return b
  const m = multiply(b,transpose(a))
  let axis = [m[1][2]-m[2][1],m[2][0]-m[0][2],m[0][1]-m[1][0]]
  if (Math.PI-angle < .0001) {
    const vectors = identity.map((v,i) => add(v,m[i]))
    axis = vectors.sort((u,v) => dot(v,v)-dot(u,u))[0]
  }
  return multiply(rotate(unit(axis),angle*t),a)
}

export function turn(move) {
  const f = move[0]
  const axis = frames[({M:'L',E:'D',S:'F'})[f] || f][0]
  const layer = 'MES'.includes(f) ? 0 : 1
  const angle = (move[1] === "'" ? 1 : move[1] === '2' ? -2 : -1)*Math.PI/2
  return {axis,layer,angle}
}
export function rotationMatrix(algorithm) {
  let matrix = identity
  for (const step of algorithm.split(' ').filter(Boolean)) {
    const {axis,angle} = turn(({x:'R',y:'U',z:'F'})[step[0]]+step.slice(1))
    matrix = multiply(rotate(axis,angle),matrix)
  }
  return matrix.map(v => v.map(Math.round))
}

export function projectPoint([x,y,z],size,focal,cx=0,cy=0) {
  const k = size/(1-z*size/focal)
  return [cx+k*x,cy-k*y]
}

// The detector and the overlay must use the same off-center camera.
export function cameraPoint({basis,origin:[x,y,z],focal,width,height},point) {
  const [a,b,c] = apply(basis,point)
  return projectPoint([a+x,b+y,c],focal/z,focal,width/2,height/2)
}
