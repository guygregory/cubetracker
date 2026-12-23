// A perspective projection of the three visible planes of a 3×3 cube.
// The model supplies the facelets after orienting the cube for the viewer.
const palette = {
  white:['#ffffff','#e6ebf3'], yellow:['#ffdf40','#f8bb09'],
  red:['#ff5649','#e62923'], orange:['#ff9939','#f36611'],
  blue:['#2884ff','#0752dc'], green:['#30d994','#00a762'],
  blank:['#e0e5ec','#bdc6d4']
}
const planes = [
  [0,(x,y) => [x,-1.5,y]],
  [9,(x,y) => [1.5,y,-x]],
  [18,(x,y) => [x,y,1.5]]
]

function project([x,y,z]) {
  const horizontal = .81*x-.586*z
  const depth = .586*x+.81*z
  const vertical = .904*y+.427*depth
  const scale = 86/(1-(.904*depth-.427*y)/14)
  return [240+horizontal*scale,229+vertical*scale]
}

function rounded(ctx, map, x, y, size, r) {
  ctx.beginPath()
  const point = (u,v) => project(map(x+u,y+v))
  const line = (u,v) => ctx.lineTo(...point(u,v))
  const corner = (u,v,a,b) => ctx.quadraticCurveTo(...point(u,v), ...point(a,b))
  ctx.moveTo(...point(r,0))
  line(size-r,0)
  corner(size,0,size,r)
  line(size,size-r)
  corner(size,size,size-r,size)
  line(r,size)
  corner(0,size,0,size-r)
  line(0,r)
  corner(0,0,r,0)
  ctx.closePath()
}

export function draw(canvas,stickers) {
  const ctx = canvas.getContext('2d')
  ctx.setTransform(2,0,0,2,0,0)
  ctx.clearRect(0,0,480,480)
  ctx.lineJoin = 'round'
  for (const [,map] of planes) {
    rounded(ctx,map,-1.5,-1.5,3,.1)
    ctx.fillStyle = '#090d15'
    ctx.fill()
    ctx.strokeStyle = '#090d15'
    ctx.lineWidth = 3
    ctx.stroke()
  }
  for (const [offset,map] of planes) {
    for (let i = 0; i < 9; i++) {
      const x = i%3-1.5, y = Math.floor(i/3)-1.5
      const gradient = (a,b) => {
        const g = ctx.createLinearGradient(...project(map(x,y)),...project(map(x+.3,y+1)))
        g.addColorStop(0,a)
        g.addColorStop(1,b)
        return g
      }
      rounded(ctx,map,x+.012,y+.012,.976,.12)
      ctx.fillStyle = gradient('#393f4a','#10131a')
      ctx.fill()
      ctx.lineWidth = 1
      ctx.strokeStyle = '#080b11'
      ctx.stroke()
      rounded(ctx,map,x+.055,y+.055,.89,.095)
      ctx.fillStyle = gradient(...palette[stickers[offset+i]])
      ctx.fill()
      ctx.strokeStyle = gradient('rgba(255,255,255,.65)','rgba(0,0,0,.13)')
      ctx.lineWidth = 1.25
      ctx.stroke()
      if (offset === 9) {
        ctx.fillStyle = 'rgba(38,16,49,.09)'
        ctx.fill()
      }
    }
  }
}
