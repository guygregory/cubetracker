import {apply, dot, frames, identity, interpolate, distance, multiply, projectPoint,
  rotate, rotationMatrix, sides, turn, transpose} from './geometry.mjs'
import {turnPath} from './model.mjs'

const palette = {
  white:['#ffffff','#e6ebf3'], yellow:['#ffdf40','#f8bb09'],
  red:['#ff5649','#e62923'], orange:['#ff9939','#f36611'],
  blue:['#2884ff','#0752dc'], green:['#30d994','#00a762'],
  blank:['#e0e5ec','#bdc6d4']
}
const demoPose = {
  orientation:multiply(rotate(identity[0],.44),rotate(identity[1],-.62)),
  size:.49,focal:2.6
}
const rearTurn = rotationMatrix('y2')

function rounded(ctx,map,x,y,w,h,r) {
  ctx.beginPath()
  const point = (u,v) => map(x+u,y+v)
  const line = (u,v) => ctx.lineTo(...point(u,v))
  const corner = (u,v,a,b) => ctx.quadraticCurveTo(...point(u,v),...point(a,b))
  ctx.moveTo(...point(r,0))
  line(w-r,0)
  corner(w,0,w,r)
  line(w,h-r)
  corner(w,h,w-r,h)
  line(r,h)
  corner(0,h,0,h-r)
  line(0,r)
  corner(0,0,r,0)
  ctx.closePath()
}

// A moving cube is split into three convex slabs perpendicular to the
// turn axis. Their depth order never changes during the twist. The dark
// internal surfaces become visible through the opened corners.
export function draw(canvas,stickers,pose=demoPose,twist=null,inferred=[]) {
  const ctx = canvas.getContext('2d')
  const {width,height} = canvas
  const size = height*pose.size, focal = height*pose.focal
  const camera = pose.orientation
  const slabs = twist ? [-1,0,1] : [0]
  if (twist) {
    const eye = apply(camera,twist.axis)[2]*focal/size
    slabs.sort((a,b)=>Math.abs(b/3-eye)-Math.abs(a/3-eye))
  }
  ctx.clearRect(0,0,width,height)
  ctx.lineJoin = 'round'
  let floor = 0
  for (const slab of slabs) {
    const basis = twist && slab===twist.layer
      ? multiply(camera,rotate(twist.axis,twist.angle)) : camera
    for (const [index,side] of sides.entries()) {
      const [n,r,d] = frames[side]
      const normal = apply(basis,n), across = apply(basis,r), down = apply(basis,d)
      const axis = twist?.axis || [0,0,0]
      const onAxis = dot(n,axis)
      const depth = onAxis ? (onAxis*slab+.5)/3 : .5
      if (normal[2]*focal <= depth*size) continue
      const startX = dot(r,axis) ? 1+slab*dot(r,axis) : 0
      const startY = dot(d,axis) ? 1+slab*dot(d,axis) : 0
      const w = dot(r,axis) ? 1 : 3, h = dot(d,axis) ? 1 : 3
      const map = (x,y) => {
        const p = normal.map((a,i)=>a*depth+across[i]*(x-1.5)/3+down[i]*(y-1.5)/3)
        const result = projectPoint(p,size,focal,width/2,height/2)
        floor = Math.max(floor,result[1])
        return result
      }
      rounded(ctx,map,startX,startY,w,h,.075)
      ctx.fillStyle = '#0a0e17'
      ctx.strokeStyle = '#070b12'
      ctx.lineWidth = Math.max(1,size*.009)
      ctx.fill()
      ctx.stroke()
      for (let y=startY;y<startY+h;y++) for (let x=startX;x<startX+w;x++) {
        const gradient = (a,b) => {
          const g = ctx.createLinearGradient(...map(x,y),...map(x+.3,y+1))
          g.addColorStop(0,a)
          g.addColorStop(1,b)
          return g
        }
        rounded(ctx,map,x+.012,y+.012,.976,.976,.115)
        ctx.fillStyle = gradient('#363e4c','#10131a')
        ctx.fill()
        ctx.lineWidth = Math.max(.8,size*.004)
        ctx.strokeStyle = '#080b11'
        ctx.stroke()
        if (depth!==.5) continue
        rounded(ctx,map,x+.047,y+.047,.906,.906,.096)
        ctx.fillStyle = gradient(...palette[stickers[index*9+y*3+x]])
        ctx.fill()
        ctx.strokeStyle = gradient('rgba(255,255,255,.65)','rgba(0,0,0,.13)')
        ctx.stroke()
        const shade = Math.max(0,.11*(1-normal[2])-.105*normal[1]+.04*normal[0])
        if (shade>.01) {
          ctx.fillStyle = 'rgba(21,20,46,'+shade+')'
          ctx.fill()
        }
        if (inferred[index*9+y*3+x]) {
          rounded(ctx,map,x+.65,y+.65,.19,.19,.095)
          ctx.strokeStyle = '#1c2b44'
          ctx.lineWidth = Math.max(2,size*.027)
          ctx.stroke()
          ctx.lineWidth *= .52
          ctx.strokeStyle = '#fff'
          ctx.stroke()
        }
      }
    }
  }
  ctx.save()
  ctx.globalCompositeOperation = 'destination-over'
  ctx.translate(width/2,floor+.016*size)
  ctx.scale(size*.81,size*.128)
  const shadow = ctx.createRadialGradient(0,0,0,0,0,1)
  shadow.addColorStop(0,'#13254151')
  shadow.addColorStop(1,'#13254100')
  ctx.fillStyle = shadow
  ctx.fillRect(-1,-1,2,2)
  ctx.restore()
}

export class Replica {
  constructor(canvas) {
    this.canvas = canvas
    this.body = this.target = demoPose
    this.queue = []
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)')
    this.resize = new ResizeObserver(() => this.paint())
    this.resize.observe(canvas)
  }

  show(stickers,state,names,pose,rear,animate=true,inferred=[]) {
    const next = pose || demoPose
    // When the camera filter holds a steady pose, the worker can keep
    // checking the scene without redrawing every sticker on the main thread.
    if (!this.frame && !this.queue.length && this.state===state && rear===this.rear &&
        this.view?.orientation===next.orientation && this.view.size===next.size &&
        this.view.focal===next.focal && stickers.every((c,i)=>c===this.colors[i]) &&
        inferred.length===this.inferred.length && inferred.every((c,i)=>c===this.inferred[i])) return
    this.view = next
    this.rear = rear
    this.target = rear ? {...next,orientation:multiply(rearTurn,next.orientation)} : next
    if (!animate || !state || !this.state || this.reduced.matches) this.queue = []
    else if (state!==this.state) {
      const moves = turnPath(this.state,state)
      if (!moves.length) this.queue = []
      let colors = this.colors
      for (const step of moves) {
        this.queue.push({...turn(step.move),colors,move:step.move,correction:rotationMatrix(step.correction)})
        colors = [...step.state].map(f=>names[f])
      }
    }
    this.state = state
    this.colors = stickers
    this.inferred = inferred
    if (!animate || this.reduced.matches || !this.started) this.body = this.target
    this.started = !!pose
    if (!this.frame) this.tick(performance.now())
  }

  paint() {
    if (!this.colors) return
    const canvas = this.canvas
    const ratio = Math.min(devicePixelRatio,2.5)
    const width = Math.round(canvas.clientWidth*ratio), height = Math.round(canvas.clientHeight*ratio)
    if (!width || !height) return
    if (canvas.width!==width || canvas.height!==height) {
      canvas.width = width
      canvas.height = height
    }
    const active = this.queue[0]
    const twist = active && {...active,angle:active.angle*(active.progress || 0)}
    draw(canvas,active?.colors || this.colors,this.body,twist,this.inferred)
  }

  tick(now) {
    this.frame = null
    const dt = Math.min(42,Math.max(0,now-(this.last || now)))
    this.last = now
    const step = this.queue[0]
    if (step) {
      if (step.start===undefined) {
        this.canvas.dataset.turn = step.move
        step.start = now
      }
      const t = Math.min(1,(now-step.start)/(step.move.endsWith('2') ? 340 : 235))
      step.progress = t*t*(3-2*t)
      if (t>=1) {
        // A middle slice moves the centers. Undo the temporary coordinate
        // change at exactly the same time that the new facelets take over.
        this.body.orientation = multiply(this.body.orientation,transpose(step.correction))
        this.queue.shift()
      }
    }
    if (!this.queue.length) delete this.canvas.dataset.turn
    const goal = this.queue.reduceRight((m,s)=>multiply(m,s.correction),this.target.orientation)
    const t = 1-Math.exp(-dt/(this.target.tracked && !step ? 24 : 46))
    const moving = distance(this.body.orientation,goal)>.002 ||
      Math.abs(this.body.size-this.target.size)>.0005
    this.body = {
      orientation:moving ? interpolate(this.body.orientation,goal,t) : goal,
      size:moving ? this.body.size+(this.target.size-this.body.size)*t : this.target.size,
      focal:this.target.focal
    }
    this.paint()
    if (moving || this.queue.length) this.frame = requestAnimationFrame(time=>this.tick(time))
  }
}
