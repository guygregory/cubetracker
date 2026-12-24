import { chromium } from 'playwright-core'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import { serve } from './server.mjs'
import { photograph } from './frames.mjs'
import { multiply, rotationMatrix } from '../src/geometry.mjs'

const server = process.env.SITE_URL ? null : serve()
if (server) await once(server,'listening')
const url = process.env.SITE_URL || 'http://127.0.0.1:'+server.address().port
const origin = new URL(url).origin
const browser = await chromium.launch({
  executablePath:process.env.CHROMIUM || '/usr/bin/chromium',
  args:['--use-fake-device-for-media-stream']
})
const errors = []
const requests = []
const watch = page => {
  page.on('pageerror',e => errors.push(String(e)))
  page.on('console',m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('request',r => requests.push(r))
  page.setDefaultTimeout(server ? 10000 : 30000)
}

const page = await browser.newPage({viewport:{width:1280,height:860}})
watch(page)
try {
  // Use the browser's permission system with a test camera. Keep the default
  // TLS checks, including when checking the deployed site in a fresh context.
  const context = page.context()
  await context.grantPermissions([],{origin})
  const response = await page.goto(url)
  assert.equal(response.status(),200)
  assert.equal(new URL(page.url()).origin,origin)
  assert.equal(await page.title(),'Cube Tracker')
  assert.ok(await page.evaluate(() => isSecureContext && !!navigator.mediaDevices))
  await page.click('#start')
  await page.waitForSelector('#overlay.failed')
  assert.match(await page.innerText('#error'),/blocked/)
  assert.ok(await page.evaluate(() => document.querySelector('video').srcObject === null))
  await context.grantPermissions(['camera'],{origin})
  await page.click('#start')
  // Include the first compilation of OpenCV on a cold browser.
  await page.waitForFunction(() => document.getElementById('hint').textContent.includes('inside the guide'),
    null,{timeout:30000})
  assert.ok(await page.evaluate(() => {
    const video = document.querySelector('video')
    return video.videoWidth > 0 && video.srcObject.getVideoTracks()[0].readyState === 'live'
      && video.srcObject.getAudioTracks().length === 0
  }))
  assert.ok(requests.some(r => new URL(r.url()).pathname.endsWith('/vendor/opencv.js')))
  await page.click('#stop')
  assert.ok(await page.evaluate(() => document.querySelector('video').srcObject === null))
  console.log('PASS secure origin, denied permission, retry with Chromium test camera, OpenCV and stop')

  // Send deterministic frames through the real video, guide, vision and UI.
  await page.addInitScript(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 720
    const ctx = canvas.getContext('2d')
    const color = {U:'#f5f5f2',R:'#de1e14',F:'#1255d6',D:'#f1dd17',L:'#f7740b',B:'#1caf51'}
    window.paintScene = polygons => {
      ctx.fillStyle = '#67584c'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      for (const {color,points} of polygons) {
        ctx.fillStyle = 'rgb('+color.join(',')+')'
        ctx.beginPath()
        for (const p of points) ctx.lineTo(...p)
        ctx.closePath()
        ctx.fill()
      }
    }
    window.paint = (grid='',glare=false,compact=false) => {
      ctx.fillStyle = '#73787c'
      ctx.fillRect(0,0,960,720)
      if (!grid) return
      ctx.save()
      ctx.translate(480,360)
      ctx.rotate(.048)
      ctx.transform(.96,.02,.05,.98,3,4)
      if (grid === 'plain') {
        ctx.fillStyle = color.L
        ctx.fillRect(-175,-175,350,350)
        ctx.restore()
        return
      }
      if (compact) {
        ctx.translate(22,-26)
        ctx.scale(.55,.55)
        if (grid === 'LLLLLLLLL') {
          // On a solid face, the four recessed intersections may be the
          // only visible grid features. A plain square was rejected above.
          ctx.fillStyle = color.L
          ctx.fillRect(-255,-255,510,510)
          ctx.fillStyle = '#17151e'
          for (const x of [-85,85]) for (const y of [-85,85]) {
            ctx.beginPath()
            ctx.arc(x,y,16,0,2*Math.PI)
            ctx.fill()
          }
          ctx.restore()
          return
        }
      }
      ctx.fillStyle = '#12141c'
      ctx.fillRect(-255,-255,510,510)
      for (let i = 0; i < 9; i++) {
        const x = i%3*170-170, y = Math.floor(i/3)*170-170
        // A small stickerless speed cube has narrow seams and rounded corners.
        const r = compact ? 84 : 76
        ctx.fillStyle = color[grid[i]]
        ctx.beginPath()
        ctx.roundRect(x-r,y-r,r*2,r*2,compact ? i === 4 ? 42 : 20 : 10)
        ctx.fill()
        // On many physical cubes a manufacturer's logo obscures the middle
        // of the white center sticker, even when the face is perfectly lit.
        if (i === 4 && grid[i] === 'U') {
          ctx.fillStyle = '#151722'
          ctx.fillRect(x-33,y-33,66,66)
          ctx.fillStyle = 'white'
          ctx.fillRect(x-17,y-17,34,34)
        }
        if (glare && i === 1) {
          ctx.fillStyle = 'white'
          ctx.fillRect(x-1,y-50,44,90)
        }
      }
      ctx.restore()
    }
    window.paint()
    const devices = ['One','Two','Broken','Portrait'].map(label => ({kind:'videoinput',label,deviceId:label}))
    navigator.mediaDevices.enumerateDevices = async () => devices
    navigator.mediaDevices.getUserMedia = async ({video}) => {
      const id = video.deviceId.exact
      if (id === 'Broken') throw new DOMException('Unavailable','NotReadableError')
      if (id === 'Portrait') {
        canvas.width = 720
        canvas.height = 960
      }
      const stream = canvas.captureStream(15)
      const interval = setInterval(() => ctx.fillRect(0,0,1,1),80)
      stream.oninactive = () => clearInterval(interval)
      stream.getVideoTracks()[0].getSettings = () => ({deviceId:id})
      window.device = id
      return stream
    }
  })
  await page.reload()
  await page.click('#start')
  await page.waitForSelector('#screen.active')
  const cube = new Cube().move("R U F' L D2 B R' U R2 B' L F")
  const grid = f => cube.asString().match(/.{9}/g)['URFDLB'.indexOf(f)]
  let compact = false
  const show = (f,glare=false) => page.evaluate(([s,g,c]) => window.paint(s,g,c),[grid(f),glare,compact])
  const wait = (selector,part) => page.waitForFunction(([sel,text]) => document.querySelector(sel).textContent.includes(text),[selector,part])
  const checkFace = async f => {
    const names = {U:'white',R:'red',F:'blue',D:'yellow',L:'orange',B:'green'}
    const expected = [...grid(f)].map(c => names[c]).join(', ')
    await page.waitForFunction(s => document.querySelector('#replica').getAttribute('aria-label').endsWith(s),expected)
  }
  await page.evaluate(() => window.paint('plain'))
  // The new document starts a fresh OpenCV worker.
  await page.waitForFunction(()=>document.getElementById('hint').textContent.includes('inside the guide'),
    null,{timeout:30000})
  const originalWorker = page.workers().find(w=>w.url().endsWith('/src/vision.js'))
  assert.ok(originalWorker)
  await page.waitForTimeout(750)
  assert.equal(await page.innerText('#count'),'0')
  assert.equal(await page.isVisible('#marks'),false)
  await show('F',true)
  await page.waitForSelector('#marks polygon:nth-child(2).bad')
  assert.equal(await page.innerText('#count'),'0')
  await show('F')
  await wait('#count','1')
  assert.ok(await page.isVisible('#inferred'))
  assert.equal(await page.innerText('#inferred'),'1 inferred')
  await page.click('#rear')
  const rear = await page.locator('#replica').getAttribute('aria-label')
  assert.equal(rear.split('Facing you: ')[1].split(', ')[4],'green')
  await page.click('#front')
  await page.selectOption('#camera','Two')
  await page.waitForFunction(() => window.device === 'Two')
  await wait('#hint','Already scanned')
  assert.ok(page.workers().includes(originalWorker),'a camera switch should keep OpenCV loaded')
  assert.equal(await page.innerText('#count'),'1')
  console.log('PASS glare, camera switch and duplicate face')
  for (const [i,f] of [...'RBL'].entries()) {
    await show(f)
    await wait('#count',String(i+2))
  }
  await show('F')
  await wait('#instruction','Tilt the top')
  await show('U')
  await wait('#count','5')
  assert.ok(await page.isVisible('#inferred'))
  await show('D')
  await wait('h1','Live tracking')
  assert.equal(await page.isVisible('#inferred'),false)
  await checkFace('D')
  await page.selectOption('#camera','Broken')
  await page.click('#previous')
  await page.waitForSelector('#screen.active')
  assert.ok(!page.workers().includes(originalWorker),'failed camera should release the worker')
  assert.equal(await page.evaluate(() => window.device),'Two')
  await page.selectOption('#camera','One')
  await page.waitForFunction(() => window.device === 'One')
  await page.waitForSelector('#screen.active')
  await wait('h1','Live tracking')
  await checkFace('D')
  for (const f of 'FRBLUD') {
    await show(f)
    await checkFace(f)
  }
  console.log('PASS six-face auto-start, 54 stickers and camera recovery')
  await show('F')
  await checkFace('F')
  for (const rear of [false,true]) for (const mirrored of [false,true]) {
    await page.click(rear ? '#rear' : '#front')
    await page.locator('#flip').setChecked(mirrored)
    assert.equal(await page.locator('#preview').evaluate(el => el.classList.contains('flipped')),mirrored)
    cube.move('R')
    await show('F')
    await checkFace(rear ? 'B' : 'F')
    cube.move("R'")
    await show('F')
    await checkFace(rear ? 'B' : 'F')
  }
  console.log('PASS identical turns in all four display combinations')
  await page.click('#front')
  cube.move('B')
  await show('F')
  await page.waitForTimeout(500)
  await checkFace('F')
  await show('U')
  await checkFace('U')
  await page.evaluate(() => window.paint())
  await page.click('#restart')
  await page.click('#confirm button[value=reset]')
  await wait('#count','0')
  assert.equal(await page.innerText('#count'),'0')
  await page.setViewportSize({width:375,height:790})
  await page.click('#how')
  await page.click('#manual .primary')
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  const panelY = () => page.locator('.replica').evaluate(el=>el.getBoundingClientRect().top+scrollY)
  const originalY = await panelY()
  const checkLayout = async () => assert.ok(Math.abs(await panelY()-originalY)<.5,'replica shifted as the scan prompt changed')
  console.log('PASS hidden turn, reset and mobile viewport')

  // A solved cube has rotational symmetry. The tilt should immediately show
  // the changed row, and the requested adjacent view should confirm it.
  cube.identity()
  compact = true
  for (const [i,f] of [...'FRBL'].entries()) {
    await show(f)
    await wait('#count',String(i+1))
    await checkLayout()
    const bounds = await page.locator('#marks polygon').first().boundingBox()
    const guide = await page.locator('#guide').boundingBox()
    assert.ok(bounds.width > guide.width*.15 && bounds.width < guide.width*.23)
  }
  await page.locator('.replica').scrollIntoViewIfNeeded()
  const cue = await page.locator('#screen + .intro').boundingBox()
  assert.ok(cue.y >= 0 && cue.y+cue.height < 790)
  await show('F')
  await wait('#instruction','Tilt the top')
  await show('U')
  await wait('#count','5')
  await checkLayout()
  await show('D')
  await wait('h1','Live tracking')
  await checkLayout()
  await show('F')
  await checkFace('F')
  cube.move('B')
  await show('U')
  await checkFace('U')
  await wait('#instruction','red center with white on top')
  await checkLayout()
  await show('R')
  await checkFace('R')
  assert.equal(await page.innerText('#status'),'Live')
  console.log('PASS stable mobile panel positions, solved scan, back turn and aligned confirmation')

  await page.evaluate(()=>window.paint())
  await page.click('#restart')
  await page.click('#confirm button[value=reset]')
  await page.locator('#flip').setChecked(false)
  cube.identity()
  cube.move("R U F' L D2 B R' U R2 B' L F")
  const camera = options => photograph(cube.asString(),{width:960,height:720,size:330,...options})
  const paint = frame => page.evaluate(polys=>window.paintScene(polys),frame.polygons)
  const corner = camera({yaw:-.78,tilt:.55,roll:-.23})
  const cover = index => {
    const tile = corner.polygons[10*corner.visible.indexOf('R')+index+1]
    return paint({polygons:[...corner.polygons,{...tile,color:[173,102,76]}]})
  }
  // A thumb hides the center, then moves onto a previously seen tile.
  // No single camera frame contains all nine clear squares of this face.
  await cover(4)
  await wait('#count','2')
  await wait('#caption','3 faces in view')
  assert.equal(await page.locator('#marks polygon').count(),27)
  assert.ok(await page.locator('#marks polygon.bad').count()>0)
  await cover(1)
  await wait('#count','3')
  assert.equal(await page.innerText('#inferred'),'6 inferred')
  assert.equal(await page.locator('#marks polygon').count(),27)
  // Three 4×4 meshes share three four-point edges and a common corner.
  assert.equal(await page.locator('#marks polygon').evaluateAll(polys=>
    new Set(polys.flatMap(p=>p.getAttribute('points').split(' '))).size),37)
  await paint(camera({basis:multiply(corner.basis,rotationMatrix("y2 z'"))}))
  await wait('h1','Live tracking')
  await paint(camera({}))
  await checkFace('F')
  await wait('#caption','1 face in view')
  // Measure the painted silhouette in the replica canvas. Require its size
  // to follow the camera even when the sticker colors never change.
  const width = async () => page.locator('#replica').evaluate(el=>{
    const ctx = el.getContext('2d')
    const pixels = ctx.getImageData(0,0,el.width,el.height).data
    let min=el.width, max=0
    for (let i=0;i<pixels.length;i+=4) {
      if (pixels[i+3]<200) continue
      const x=i/4%el.width
      min=Math.min(x,min)
      max=Math.max(x,max)
    }
    return (max-min)/el.height
  })
  await page.waitForTimeout(550)
  const close = await width()
  assert.ok(close>.5 && close<.59)
  await paint(camera({size:230}))
  await page.waitForTimeout(850)
  const far = await width()
  assert.ok(far>.32 && far<.40 && far<close*.8)
  await paint(corner)
  await page.waitForSelector('#marks polygon:nth-child(27)')
  await page.waitForTimeout(500)
  // Record the actual painted intermediate frames. A polling selector
  // can miss the entire quarter turn between two of its retries.
  await page.evaluate(()=>{
    const canvas = document.querySelector('#replica')
    const ctx = canvas.getContext('2d')
    window.animation = {steps:[],done:false}
    const record = () => {
      const move = canvas.dataset.turn
      if (move) {
        const data = ctx.getImageData(0,0,canvas.width,canvas.height).data
        let sample=0
        for (let i=0;i<data.length;i+=124) sample = (sample*31+data[i])|0
        window.animation.steps.push({move,sample})
      } else if (window.animation.steps.length) {
        window.animation.done = true
        return
      }
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
  })
  cube.move('R')
  await paint(camera({basis:corner.basis}))
  await page.waitForFunction(()=>window.animation.done)
  const steps = await page.evaluate(()=>window.animation.steps)
  assert.deepEqual([...new Set(steps.map(s=>s.move))],['R'])
  assert.ok(new Set(steps.map(s=>s.sample)).size>=3)
  await checkFace('F')
  assert.equal(await page.innerText('#status'),'Live')
  console.log('PASS overlapping three-face scans with a hidden center, distance matching and animated right layer')

  // Follow a face beyond the top of the camera and back. Each step must
  // reach its actual screen position, including when the center is gone.
  const slide = async y => {
    const frame = camera({yaw:-.07,tilt:-.10,offset:[0,y]})
    await paint(frame)
    await page.waitForFunction(target=>{
      const marks = document.querySelector('#marks')
      if (marks.childElementCount!==9) return false
      const points = [...marks.children[4].points]
      return Math.abs(points.reduce((sum,p)=>sum+p.y/4,0)-target)<6
    },frame.project([0,0,.5])[1]/2)
  }
  for (let y=0;y>=-320;y-=32) await slide(y)
  await wait('#hint','back into view')
  await checkFace('F')
  assert.equal(await page.innerText('#status'),'Live')
  for (let y=-288;y<=0;y+=32) await slide(y)
  await paint({polygons:[]})
  await page.waitForSelector('#marks',{state:'hidden'})
  await paint(camera({basis:corner.basis}))
  await wait('#caption','3 faces in view')
  await checkFace('F')
  assert.equal(await page.innerText('#status'),'Live')
  console.log('PASS clipped center, return, loss of the entire cube and reacquisition')

  await page.evaluate(()=>window.paint())
  await page.click('#restart')
  await page.click('#confirm button[value=reset]')
  await page.selectOption('#camera','Portrait')
  await page.waitForFunction(()=>document.querySelector('video').videoHeight===960)
  const portrait = {width:720,height:960,size:270,shift:[44,-20]}
  const blue = photograph(new Cube().asString(),portrait)
  await paint(blue)
  await wait('#count','1')
  const screen = await page.locator('#preview').boundingBox()
  const video = await page.locator('video').boundingBox()
  assert.deepEqual(await page.locator('#feed').boundingBox(),screen)
  assert.ok(Math.abs(video.width-screen.width)<.1)
  assert.ok(Math.abs(video.width/video.height-.75)<.001)
  for (const flip of [false,true]) {
    await page.locator('#flip').setChecked(flip)
    const [x,y] = blue.polygons[0].points[0]
    const tile = await page.locator('#marks polygon').first().boundingBox()
    const projectedX = video.x+video.width*(flip ? 1-x/720 : x/720)
    assert.ok(Math.abs(projectedX-tile.x-(flip ? tile.width : 0))<4)
    assert.ok(Math.abs(video.y+video.height*y/960-tile.y)<4)
    // Check the actual preview pixels too. Even if a phone letterboxes
    // its native video, a blue tile must fill the projected guide.
    const rgb = await page.locator('#feed').evaluate((el,{tile,flip})=>{
      const box = el.getBoundingClientRect()
      const u = (tile.x+tile.width/2-box.x)/box.width
      const v = (tile.y+tile.height/2-box.y)/box.height
      return [...el.getContext('2d').getImageData(el.width*(flip ? 1-u : u),el.height*v,1,1).data]
    },{tile,flip})
    assert.ok(rgb[2]>170 && rgb[0]<50)
  }
  const held = await page.locator('#replica').getAttribute('aria-label')
  await paint(camera(portrait))
  await wait('h1','Recheck scan')
  await wait('#hint','Tilt to include')
  assert.equal(await page.locator('#replica').getAttribute('aria-label'),held)
  await paint(camera({...portrait,yaw:-.64,shift:[0,0]}))
  await wait('#count','2')
  await checkFace('F')
  await wait('h1','Scan your cube')
  console.log('PASS portrait crop, mirrored grid, inferred centers and verified replacement of an incorrect solid face')

  // Two full faces plus two partial ones. The same yellow edge must be
  // correctable while the red corner is still covered, without a reset.
  await paint({polygons:[]})
  await page.click('#restart')
  await page.click('#confirm button[value=reset]')
  const codes = {W:'U',Y:'D',B:'F',G:'B',O:'L',R:'R'}
  const clipFace = async (grid,covered) => {
    const cells = [...grid].map(c=>codes[c]).join('')
    const frame = photograph('U'.repeat(18)+cells+'U'.repeat(27),portrait)
    if (covered!==undefined) frame.polygons[covered+1].color = [173,102,76]
    await paint(frame)
  }
  const facing = colors => page.waitForFunction(s=>document.querySelector('#replica')
    .getAttribute('aria-label').endsWith(s),colors)
  await clipFace('BOGGYBGRB')
  await wait('#count','1')
  await clipFace('RRGWOYWOY')
  await wait('#count','2')
  await clipFace('YOOBWGBRW',1)
  await facing('yellow, blank, orange, blue, white, green, blue, red, white')
  await clipFace('WBRWBGRGG',2)
  await facing('white, blue, red, white, blue, green, red, green, green')
  assert.equal(await page.innerText('#inferred'),'12 inferred')
  await clipFace('WBRWBYRGG',2)
  await page.waitForFunction(()=>{
    const checking = document.querySelector('#marks .checking')?.getBoundingClientRect()
    const covered = document.querySelector('#marks .bad')?.getBoundingClientRect()
    return checking && covered && checking.y>covered.y && Math.abs(checking.x-covered.x)<5
  })
  await facing('white, blue, red, white, blue, yellow, red, green, green')
  await wait('#hint','Sticker corrected to yellow')
  assert.equal(await page.innerText('#count'),'2')
  assert.equal(await page.innerText('#inferred'),'11 inferred')
  await clipFace('WBRWBYRGG')
  await wait('#count','3')
  await clipFace('YWWORYYRB')
  await wait('#count','4')
  await clipFace('YOOBWGBRW')
  await wait('#count','5')
  await clipFace('OBOGGWRYO')
  await wait('h1','Live tracking')
  await checkLayout()
  console.log('PASS one disputed edge corrected with the corner hidden, then all six faces confirmed')
  const activeWorker = page.workers().find(w=>w.url().endsWith('/src/vision.js'))
  assert.ok(activeWorker)
  await Promise.all([activeWorker.waitForEvent('close'),page.click('#stop')])
  assert.ok(await page.isVisible('main > .intro'))
  assert.deepEqual(errors,[])
  assert.ok(requests.every(r => r.method() === 'GET' && new URL(r.url()).origin === origin))
  console.log('PASS camera shutdown and same-origin GETs only')
} catch (error) {
  console.error(errors,await page.innerText('body'))
  throw error
} finally {
  await browser.close()
  server?.close()
}
