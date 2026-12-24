import { Session } from './session.mjs'
import { draw } from './render.mjs'
import { hsv, label } from './colors.mjs'
import { project } from './model.mjs'

const $ = id => document.getElementById(id)
const video = document.querySelector('video')
const canvas = document.querySelector('canvas')
const sample = document.createElement('canvas')
sample.width = sample.height = 360
const ctx = sample.getContext('2d',{willReadFrequently:true})
const demo = ['white','red','blue','yellow','orange','green'].flatMap(c => Array(9).fill(c))
const initial = $('instruction').textContent
const mobile = matchMedia('(max-width: 740px)')
const intro = document.querySelector('.intro')
const panels = document.querySelector('.panels')
let session = new Session()
let rear = false
let stream, worker, lastDevice, fallback, timer
let busy = false
let steady = '', since = 0, lastSeen = 0, accepted = ''
for (let i=0; i<9; i++) $('marks').append(document.createElementNS('http://www.w3.org/2000/svg','polygon'))

function positionInstructions() {
  // Keep the current step next to the camera even when scrolled to the replica.
  const inPanel = mobile.matches && !!stream
  if (inPanel && intro.previousElementSibling !== $('screen')) $('screen').after(intro)
  if (!inPanel && intro.nextElementSibling !== panels) panels.before(intro)
}
mobile.addEventListener('change',positionInstructions)

function refresh() {
  positionInstructions()
  const {live,count,review,ask} = session
  $('title').textContent = !stream && count ? 'Camera paused' : review.length ? 'Recheck your cube' : live ? 'Live tracking' : 'Scan your cube'
  $('instruction').textContent = stream ? session.instruction($('flip').checked) :
    count ? 'Start the camera to continue from your saved position.' : initial
  $('count').textContent = count
  document.querySelectorAll('.meter span').forEach((el,i) => el.classList.toggle('done',i<count))
  $('status').textContent = !count ? 'Preview' : !stream ? 'Paused' :
    review.length || ask ? 'Checking' : live ? 'Live' : 'Scanning'
  $('status').className = !count || !stream ? '' : live && !ask ? 'live' : 'scanning'
  $('caption').textContent = !count ? 'Waiting for first face' :
    rear ? 'Opposite the camera' : 'Facing the camera'
  const stickers = count ? session.display(rear) : project(demo,'',rear)
  draw(canvas,stickers)
  canvas.setAttribute('aria-label', count ?
    `3D cube, ${rear ? 'rear' : 'front'} view. Facing you: ${stickers.slice(18,27).join(', ')}` : 'Example of a solved cube')
  $('front').setAttribute('aria-pressed',!rear)
  $('rear').setAttribute('aria-pressed',rear)
}

function hint(text='', bad=[]) {
  if ($('hint').textContent !== text) {
    $('hint').hidden = !text
    $('hint').textContent = text
  }
  Array.from($('marks').children).forEach((el,i) => el.classList.toggle('bad',bad.includes(i)))
}

function receive({samples,uncertain,vertices,missing}) {
  // Small shifts can briefly hide a thin seam. Bridge a short detection
  // gap, but never count a missing or uncertain frame as a reading.
  const now = performance.now()
  if (missing && steady && now-lastSeen < 230) return
  $('guide').classList.toggle('detected',!missing)
  // The SVG uses the worker's 360 px crop, including its 36 px margin.
  // Mirroring the preview transforms both the guide and the video together.
  if (vertices) Array.from($('marks').children).forEach((el,i) => {
    const p = i+Math.floor(i/3)
    el.setAttribute('points',[p,p+1,p+5,p+4].map(k => vertices[k].join(',')).join(' '))
  })
  if (missing || uncertain.length) {
    steady = ''
    if (missing) hint('Center one face inside the guide')
    else hint('Uncover the marked squares or tilt slightly',uncertain)
    return
  }
  const colors = samples.map(hsv)
  const signature = colors.map(label).join('/')
  lastSeen = now
  if (steady !== signature) {
    steady = signature
    since = now
    hint('Hold steady…')
    return
  }
  if (now-since < (session.live ? 230 : 460)) return
  if (accepted === signature) {
    if ($('hint').textContent === 'Hold steady…') hint()
    return
  }
  const result = session.observe(colors)
  if (result.uncertain) {
    hint('Tilt slightly to clear the highlighted squares',result.uncertain)
    return
  }
  accepted = signature
  refresh()
  if (result.invalid || result.recover) {
    accepted = ''
    steady = ''
    hint('Check the requested center color')
  } else if (result.wrongFace || result.duplicate) {
    hint(result.duplicate ? 'Already scanned · Rotate to the next face' : 'Check the requested face')
  } else if (result.ask) {
    hint(`Show the ${session.names[result.ask]} center`)
  } else {
    hint()
  }
}

function capture() {
  if (!stream) return
  if (video.readyState < 2) {
    timer = setTimeout(capture,100)
    return
  }
  const w = video.videoWidth, h = video.videoHeight
  const scale = Math.max(video.clientWidth/w,video.clientHeight/h)
  const side = $('guide').clientHeight/.8/scale
  ctx.drawImage(video,(w-side)/2,(h-side)/2,side,side,0,0,360,360)
  const frame = ctx.getImageData(0,0,360,360)
  worker.postMessage(frame,[frame.data.buffer])
}

function stop() {
  clearTimeout(timer)
  if (worker) {
    worker.onmessage = worker.onerror = null
    worker.terminate()
  }
  worker = null
  stream?.getTracks().forEach(track => track.stop())
  stream = null
  video.pause()
  video.srcObject = null
  accepted = steady = ''
  $('screen').classList.remove('active')
  $('guide').classList.remove('detected')
  $('overlay').hidden = false
  $('stop').hidden = true
  $('start').querySelector('span').textContent = 'Start camera'
  hint()
  refresh()
}

function failure(message) {
  stop()
  $('error').textContent = message
  $('overlay').classList.add('failed')
  $('start').querySelector('span').textContent = 'Try again'
  $('previous').hidden = !fallback
}

async function cameras(selected) {
  if (!navigator.mediaDevices?.enumerateDevices) return
  const devices = (await navigator.mediaDevices.enumerateDevices())
    .filter(d => d.kind === 'videoinput' && d.deviceId)
  if (!devices.length) return
  const picker = $('camera')
  const choice = selected || picker.value
  picker.replaceChildren(...devices.map((d,i) => new Option(d.label || 'Camera '+(i+1),d.deviceId)))
  if (devices.some(d => d.deviceId === choice)) picker.value = choice
}

async function start(device) {
  if (busy) return
  busy = true
  fallback = lastDevice && lastDevice !== device ? lastDevice : ''
  stop()
  $('camera').disabled = $('start').disabled = true
  $('start').querySelector('span').textContent = 'Starting…'
  $('overlay').classList.remove('failed')
  $('error').textContent = ''
  $('previous').hidden = true
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      failure('Camera access requires HTTPS or localhost and a supported browser.')
      return
    }
    stream = await navigator.mediaDevices.getUserMedia({ audio:false, video:{
      width:{ideal:1280},height:{ideal:960},...(device && {deviceId:{exact:device}})
    }})
    // Wait for the replacement stream's metadata. A pending load from
    // detaching the previous camera can otherwise abort play() in Chromium.
    await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('Camera timed out')),10000)
      video.onloadedmetadata = () => {
        clearTimeout(timeout)
        resolve()
      }
      video.srcObject = stream
    })
    await video.play()
    const track = stream.getVideoTracks()[0]
    const active = track.getSettings().deviceId || device
    await cameras(active).catch(() => {})
    track.onended = () => {
      if (stream?.getVideoTracks()[0] === track) failure('Camera disconnected. Select another camera or try again.')
    }
    lastDevice = active || $('camera').value
    fallback = ''
    $('screen').classList.add('active')
    $('overlay').hidden = true
    $('stop').hidden = false
    refresh()
    hint('Loading local vision…')
    worker = new Worker(new URL('./vision.js',import.meta.url))
    const current = worker
    const failed = () => current === worker && failure('Could not start local vision. Reload the page or try again.')
    worker.onerror = failed
    worker.onmessage = ({data}) => {
      if (worker !== current) return
      if (data.error) {
        console.error(data.error)
        failed()
        return
      }
      if (!data.ready) receive(data)
      timer = setTimeout(capture,80)
    }
  } catch (err) {
    failure(err.name === 'NotAllowedError' ?
      'Camera access is blocked. Allow camera access in your browser settings and try again.' :
      'Camera unavailable. Check the connection or choose another camera.')
  } finally {
    busy = false
    $('camera').disabled = $('start').disabled = false
  }
}

$('start').onclick = () => start($('camera').value)
$('previous').onclick = () => start(fallback)
$('stop').onclick = stop
$('camera').onchange = () => {
  if (stream || $('error').textContent) start($('camera').value)
}
$('flip').onchange = e => {
  $('preview').classList.toggle('flipped',e.target.checked)
  refresh()
}
$('front').onclick = () => { rear = false; refresh() }
$('rear').onclick = () => { rear = true; refresh() }
$('how').onclick = () => $('manual').showModal()
$('restart').onclick = () => $('confirm').showModal()
$('confirm').onclose = () => {
  if ($('confirm').returnValue !== 'reset') return
  $('confirm').returnValue = ''
  session = new Session()
  steady = accepted = ''
  hint()
  refresh()
}
window.addEventListener('pagehide',stop)
navigator.mediaDevices?.addEventListener?.('devicechange',() => cameras().catch(() => {}))
cameras().catch(() => {})
refresh()
