// Only a center crop enters this worker. Only nine RGB samples, grid
// coordinates and quality flags leave it.
importScripts('../vendor/opencv.js')

function quadrilaterals(mask, minArea, maxArea, mode) {
  const contours = new cv.MatVector()
  const hierarchy = new cv.Mat()
  const polygon = new cv.Mat()
  const quads = []
  try {
    cv.findContours(mask,contours,hierarchy,mode,cv.CHAIN_APPROX_SIMPLE)
    for (let i=0; i<contours.size(); i++) {
      const c = contours.get(i)
      try {
        const area = cv.contourArea(c)
        if (area < minArea || area > maxArea) continue
        const rect = cv.boundingRect(c)
        if (area < .55*rect.width*rect.height || Math.abs(rect.width/rect.height-1) > .45) continue
        cv.approxPolyDP(c,polygon,.045*cv.arcLength(c,true),true)
        if (polygon.rows !== 4 || !cv.isContourConvex(polygon)) continue
        const x = rect.x+rect.width/2, y = rect.y+rect.height/2
        quads.push({ x,y,area,corners:Array.from(polygon.data32S) })
      } finally { c.delete() }
    }
    return quads
  } finally {
    contours.delete()
    hierarchy.delete()
    polygon.delete()
  }
}

// Convert positions measured in tiles to pixels. (0,0) is the top left
// tile's center and (2,2) is the bottom right tile's center.
function fit(grid, pixels) {
  const coords = list => cv.matFromArray(list.length/2,1,cv.CV_32FC2,list)
  const source = coords(grid), target = coords(pixels)
  const transform = cv.findHomography(source,target,0)
  try {
    if (transform.empty()) return
    const h = Array.from(transform.data64F)
    return (x,y) => {
      const w = h[6]*x+h[7]*y+h[8]
      return [(h[0]*x+h[1]*y+h[2])/w,(h[3]*x+h[4]*y+h[5])/w]
    }
  } finally {
    source.delete()
    target.delete()
    transform.delete()
  }
}

function aligned(point,size) {
  if (!point) return false
  const [cx,cy] = point(1,1)
  if (Math.hypot(cx-size/2,cy-size/2) > size*.21) return false
  // Reject extreme perspective before extrapolating to the guide's edges.
  for (const u of [-.5,2.5]) for (const v of [-.5,2.5]) {
    if (!point(u,v).every(n => n >= -.15*size && n <= 1.15*size)) return false
  }
  for (let i=0;i<9;i++) {
    const col = i%3, row = Math.floor(i/3)
    const [x,y] = point(col,row)
    if (!(x >= 20 && y >= 20 && x <= size-20 && y <= size-20)) return false
    for (const [u,v] of [[1,0],[0,1]]) {
      if (col+u>2 || row+v>2) continue
      const [a,b] = point(col+u,row+v)
      const along = (a-x)*u+(b-y)*v
      const across = (a-x)*v+(b-y)*u
      if (along < size*.093 || along > size*.365 || Math.abs(across) > .44*along) return false
    }
  }
  return true
}

function stickerGrid(image, own) {
  const size = image.width, pitch = size*.8/3
  const src = own(cv.matFromImageData(image))
  const edge = own(new cv.Mat())
  // Keep color edges even when two neighboring tiles have similar luminance.
  cv.GaussianBlur(src,src,new cv.Size(5,5),0)
  cv.Canny(src,edge,25,65)
  cv.morphologyEx(edge,edge,cv.MORPH_CLOSE,own(cv.Mat.ones(3,3,cv.CV_8U)))
  const squares = quadrilaterals(edge,pitch*pitch*.12,pitch*pitch*1.35,cv.RETR_LIST)
  if (squares.length < 5) return
  // Scale the grid to the observed tile size. Inner and outer contours of
  // one sticker vote for the same location and count only once.
  const sorted = squares.map(t => Math.sqrt(t.area)).sort((a,b) => a-b)
  const step = sorted[Math.floor(sorted.length/2)]*1.1
  const anchors = squares.filter(t => Math.hypot(t.x-size/2,t.y-size/2) < size*.19)
  anchors.push({x:size/2,y:size/2})
  let best = []
  for (const {x,y} of anchors) {
    const tiles = []
    for (const tile of squares) {
      const dx = (tile.x-x)/step, dy = (tile.y-y)/step
      const col = Math.round(dx)+1, row = Math.round(dy)+1
      if (col<0 || col>2 || row<0 || row>2 ||
          Math.hypot(dx+1-col,dy+1-row) > .44) continue
      const index = row*3+col
      if (!tiles[index] || tiles[index].area < tile.area) tiles[index] = {...tile,col,row}
    }
    const found = tiles.filter(Boolean)
    if (found.length <= best.length || new Set(found.map(t => t.row)).size < 3 ||
        new Set(found.map(t => t.col)).size < 3) continue
    best = found
  }
  if (best.length < 5) return
  const point = fit(best.flatMap(t=>[t.col,t.row]),best.flatMap(t=>[t.x,t.y]))
  if (!aligned(point,size)) return
  if (best.some(t => {
    const [x,y] = point(t.col,t.row)
    return Math.hypot(x-t.x,y-t.y) > step*.16
  })) return
  return point
}

// A stickerless solved face often has no closed outlines around individual
// tiles. Fit its colored perimeter and verify the four dark intersections.
// This additional evidence rejects plain squares and nearby background.
function solidGrid({data,width:size}, own) {
  const channels = [[],[],[]]
  for (let y=-40;y<=40;y+=5) for (let x=-40;x<=40;x+=5) {
    const offset = ((size/2+y)*size+size/2+x)*4
    channels.forEach((a,k) => a.push(data[offset+k]))
  }
  const seed = channels.map(a => a.sort((a,b)=>a-b)[Math.floor(a.length/2)])
  const value = Math.max(...seed)
  if (value < 55) return
  const mask = own(new cv.Mat(size,size,cv.CV_8U))
  const pixels = mask.data
  for (let i=0;i<pixels.length;i++) {
    const r=data[i*4],g=data[i*4+1],b=data[i*4+2]
    const v=Math.max(r,g,b)
    const ratio=v/value, distance=v*.20
    pixels[i] = ratio>.58 && ratio<1.52 && Math.abs(r-ratio*seed[0])<distance &&
      Math.abs(g-ratio*seed[1])<distance && Math.abs(b-ratio*seed[2])<distance ? 255 : 0
  }
  cv.morphologyEx(mask,mask,cv.MORPH_CLOSE,own(cv.Mat.ones(9,9,cv.CV_8U)))
  const quads = quadrilaterals(mask,size*size*.10,size*size*.97,cv.RETR_EXTERNAL)
  for (const {x,y,corners} of quads) {
    const order = []
    for (let i=0;i<8;i+=2) {
      const index = (corners[i]>x?1:0)+(corners[i+1]>y?2:0)
      order[index] = [corners[i],corners[i+1]]
    }
    if (order.flat().length !== 8) continue
    const point = fit([-.5,-.5,2.5,-.5,-.5,2.5,2.5,2.5],order.flat())
    if (!aligned(point,size)) continue
    let gaps = 0
    for (const u of [.5,1.5]) for (const v of [.5,1.5]) {
      let dark = 0
      for (let i=-4;i<=4;i++) for (let j=-4;j<=4;j++) {
        const [px,py] = point(u+i*.04,v+j*.04)
        const offset = (Math.round(py)*size+Math.round(px))*4
        if (Math.max(data[offset],data[offset+1],data[offset+2]) < .65*value) dark++
      }
      if (dark>=5) gaps++
    }
    if (gaps >= 3) return point
  }
}

function measure(image) {
  const mats = []
  const own = mat => { mats.push(mat); return mat }
  try {
    const point = stickerGrid(image,own) || solidGrid(image,own)
    if (!point) return { missing:true }
    const size = image.width
    const vertices = Array.from({length:16}, (_,i) =>
      point(i%4-.5,Math.floor(i/4)-.5).map(Math.round))
    const uncertain = []
    const samples = Array.from({length:9},(_,i) => {
      const channels = [[],[],[]]
      // Sample in tile coordinates so that small or tilted faces do not
      // pick up adjacent colors. Avoid the logo and corner holes on centers.
      const step = i === 4 ? .04 : .022
      for (let dy=-8;dy<=8;dy++) for (let dx=-8;dx<=8;dx++) {
        if (i === 4 && (Math.max(Math.abs(dx),Math.abs(dy))<7 ||
                        Math.min(Math.abs(dx),Math.abs(dy))>4)) continue
        const [x,y] = point(i%3+dx*step,Math.floor(i/3)+dy*step)
        if (!(x >= 0 && y >= 0 && x <= size-1 && y <= size-1)) continue
        const offset = (Math.round(y)*size+Math.round(x))*4
        channels.forEach((a,k) => a.push(image.data[offset+k]))
      }
      channels.forEach(a => a.sort((a,b) => a-b))
      const n = channels[0].length
      const median = channels.map(a => a[Math.floor(n/2)])
      // Logos can still overlap a small part of the sampled ring.
      const tail = Math.floor(n*(i === 4 ? .20 : .10))
      if (n < 40 || Math.max(...median) < 55 ||
          channels.some(a => a[n-1-tail]-a[tail] > 76)) uncertain.push(i)
      return median
    })
    return { samples, uncertain, vertices }
  } finally {
    for (const mat of mats) mat.delete()
  }
}

function ready() {
  self.onmessage = ({data}) => {
    try { self.postMessage(measure(data)) }
    catch (err) { self.postMessage({error:String(err)}) }
  }
  self.postMessage({ready:true})
}
if (cv.Mat) ready()
else cv.onRuntimeInitialized = ready
