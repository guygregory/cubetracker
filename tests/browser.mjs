import { chromium } from 'playwright-core'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import Cube from '../vendor/cube.js'
import { serve } from './server.mjs'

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
  await page.waitForFunction(() => document.getElementById('hint').textContent.includes('inside the guide'))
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
    const devices = ['One','Two','Broken'].map(label => ({kind:'videoinput',label,deviceId:label}))
    navigator.mediaDevices.enumerateDevices = async () => devices
    navigator.mediaDevices.getUserMedia = async ({video}) => {
      const id = video.deviceId.exact
      if (id === 'Broken') throw new DOMException('Unavailable','NotReadableError')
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
    await page.waitForFunction(s => document.querySelector('canvas').getAttribute('aria-label').endsWith(s),expected)
  }
  await page.evaluate(() => window.paint('plain'))
  await wait('#hint','inside the guide')
  await page.waitForTimeout(750)
  assert.equal(await page.innerText('#count'),'0')
  assert.equal(await page.isVisible('#marks'),false)
  await show('F',true)
  await page.waitForSelector('#marks polygon:nth-child(2).bad')
  assert.equal(await page.innerText('#count'),'0')
  await show('F')
  await wait('#count','1')
  await page.selectOption('#camera','Two')
  await page.waitForFunction(() => window.device === 'Two')
  await wait('#hint','Already scanned')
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
  await show('D')
  await wait('h1','Live tracking')
  await checkFace('D')
  await page.selectOption('#camera','Broken')
  await page.click('#previous')
  await page.waitForSelector('#screen.active')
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
  console.log('PASS hidden turn, reset and mobile viewport')

  // A solved cube has rotational symmetry. The tilt should immediately show
  // the changed row, and the requested adjacent view should confirm it.
  cube.identity()
  compact = true
  for (const [i,f] of [...'FRBL'].entries()) {
    await show(f)
    await wait('#count',String(i+1))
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
  await show('D')
  await wait('h1','Live tracking')
  await show('F')
  await checkFace('F')
  cube.move('B')
  await show('U')
  await checkFace('U')
  await wait('#instruction','red center with white on top')
  await show('R')
  await checkFace('R')
  assert.equal(await page.innerText('#status'),'Live')
  await page.click('#stop')
  assert.ok(await page.isVisible('main > .intro'))
  assert.deepEqual(errors,[])
  assert.ok(requests.every(r => r.method() === 'GET' && new URL(r.url()).origin === origin))
  console.log('PASS mobile solved scan, back turn, aligned confirmation and same-origin GETs only')
} catch (error) {
  console.error(errors,await page.innerText('body'))
  throw error
} finally {
  await browser.close()
  server?.close()
}
