// Runs in a dedicated worker. Only a center crop enters the worker, and only
// nine RGB samples and quality flags leave it.
importScripts('../vendor/opencv.js')

function measure(image) {
  const mats = []
  const own = mat => { mats.push(mat); return mat }
  try {
    const src = own(cv.matFromImageData(image))
    const gray = own(new cv.Mat())
    const edge = own(new cv.Mat())
    const contours = own(new cv.MatVector())
    const hierarchy = own(new cv.Mat())
    const polygon = own(new cv.Mat())
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY)
    cv.GaussianBlur(gray, gray, new cv.Size(5,5), 0)
    cv.Canny(gray,edge,25,65)
    const kernel = own(cv.Mat.ones(3,3,cv.CV_8U))
    cv.morphologyEx(edge,edge,cv.MORPH_CLOSE,kernel)
    cv.findContours(edge,contours,hierarchy,cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE)

    const tiles = []
    const size = image.width
    const guide = size*.8
    const pitch = guide/3
    // Match square outlines to the guide, rejecting background clutter and
    // duplicate inner/outer contours. Fit the actual grid before sampling.
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i)
      const rect = cv.boundingRect(c)
      const area = cv.contourArea(c)
      cv.approxPolyDP(c,polygon,.055*cv.arcLength(c,true),true)
      c.delete()
      if (polygon.rows !== 4 || !cv.isContourConvex(polygon) ||
          area < pitch*pitch*.23 || area > pitch*pitch*1.35 ||
          area < .55*rect.width*rect.height || Math.abs(rect.width/rect.height-1) > .45) continue
      const x = rect.x+rect.width/2, y = rect.y+rect.height/2
      const col = Math.round((x-size/2)/pitch)+1
      const row = Math.round((y-size/2)/pitch)+1
      if (col < 0 || col > 2 || row < 0 || row > 2) continue
      const index = 3*row+col
      if (!tiles[index] || tiles[index].area < area) tiles[index] = { x,y,area,col,row }
    }
    const found = tiles.filter(Boolean)
    if (found.length < 5 || new Set(found.map(t => t.row)).size < 3 ||
        new Set(found.map(t => t.col)).size < 3) return { missing:true }
    const coords = list => own(cv.matFromArray(found.length,1,cv.CV_32FC2,list))
    const grid = coords(found.flatMap(t => [t.col,t.row]))
    const camera = coords(found.flatMap(t => [t.x,t.y]))
    const transform = own(cv.findHomography(grid,camera,0))
    if (transform.empty()) return { missing:true }
    const h = transform.data64F
    const point = (x,y) => {
      const w = h[6]*x+h[7]*y+h[8]
      return [(h[0]*x+h[1]*y+h[2])/w,(h[3]*x+h[4]*y+h[5])/w]
    }
    const points = Array.from({length:9},(_,i) => point(i%3,Math.floor(i/3)))
    if (points.some(([x,y],i) => {
      const dx = x-size/2-(i%3-1)*pitch
      const dy = y-size/2-(Math.floor(i/3)-1)*pitch
      const tile = tiles[i]
      return !Number.isFinite(x+y) || Math.hypot(dx,dy) > pitch*.62 ||
        (tile && Math.hypot(x-tile.x,y-tile.y) > pitch*.14)
    })) return { missing:true }

    const uncertain = []
    const samples = points.map((_,i) => {
      const channels = [[],[],[]]
      // Sample in tile coordinates so that small or tilted faces do not
      // pick up adjacent colors. Leave the printed logo out of the center.
      const step = i === 4 ? .04 : .022
      for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
        if (i === 4 && Math.max(Math.abs(dx),Math.abs(dy)) < 7) continue
        const [x,y] = point(i%3+dx*step,Math.floor(i/3)+dy*step)
        const offset = (Math.round(y)*size+Math.round(x))*4
        channels.forEach((a,k) => a.push(image.data[offset+k]))
      }
      channels.forEach(a => a.sort((a,b) => a-b))
      const n = channels[0].length
      const median = channels.map(a => a[Math.floor(n/2)])
      if (Math.max(...median) < 55 ||
          channels.some(a => a[Math.floor(.9*n)]-a[Math.floor(.1*n)] > 76)) uncertain.push(i)
      return median
    })
    return { samples, uncertain }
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
