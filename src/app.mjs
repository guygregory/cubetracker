import { Session, SteadyViews } from './session.mjs'
import { Replica } from './render.mjs'
import { hsv } from './colors.mjs'
import { faces } from './model.mjs'
import { distance } from './geometry.mjs'

const $ = id => document.getElementById(id)
const video = document.querySelector('video')
const canvas = document.querySelector('canvas')
const replica = new Replica(canvas)
const sample = document.createElement('canvas')
sample.height = 360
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
const steady = new SteadyViews()
let lastSeen = 0, nextCapture = 0, accepted = ''
let cameraPose = null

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
  caption($('marks').childElementCount/9)
  const stickers = session.display(rear)
  showCube()
  canvas.setAttribute('aria-label', count ?
    `3D cube, ${rear ? 'rear' : 'front'} view. Facing you: ${stickers.slice(18,27).join(', ')}` : 'Example of a solved cube')
  $('front').setAttribute('aria-pressed',!rear)
  $('rear').setAttribute('aria-pressed',rear)
}

function showCube(frame) {
  const colors = session.count || cameraPose ? session.stickers : demo
  // Preview new readable squares while the scan settles. A saved face
  // always takes precedence, even if the current view is partially covered.
  if (frame && !session.tracker) for (const view of frame.parts) {
    if (session.scans[view.slot]) continue
    const start = faces.indexOf(view.slot)*9
    view.canonical.forEach((color,i) => {
      if (color!=='?') colors[start+i] = color
    })
  }
  replica.show(colors,session.tracker?.view.state,session.names,cameraPose,rear,!!stream)
}

function hint(text='') {
  if ($('hint').textContent !== text) {
    $('hint').hidden = !text
    $('hint').textContent = text
  }
}

function caption(count) {
  const text = stream && count && !rear ? count+(count===1 ? ' face in view' : ' faces in view') :
    !session.count ? 'Waiting for first face' : rear ? 'Opposite the camera' : 'Facing the camera'
  if ($('caption').textContent!==text) $('caption').textContent = text
}

function mark(views,parts=[]) {
  caption(views.length)
  const marks = $('marks')
  $('guide').classList.toggle('detected',!!views.length)
  while (marks.childElementCount>9*views.length) marks.lastChild.remove()
  while (marks.childElementCount<9*views.length)
    marks.append(document.createElementNS('http://www.w3.org/2000/svg','polygon'))
  for (const [j,{side,vertices,uncertain}] of views.entries()) {
    const bad = parts.find(p=>p.side===side)?.bad || uncertain
    for (let i=0;i<9;i++) {
      const el = marks.children[9*j+i]
      const p = i+Math.floor(i/3)
      el.setAttribute('points',[p,p+1,p+5,p+4].map(k=>vertices[k].join(',')).join(' '))
      el.classList.toggle('bad',bad.includes(i))
    }
  }
}

function receive({views,orientation,size,focal,missing}) {
  const now = performance.now()
  if (missing) {
    if (lastSeen && now-lastSeen<220) return
    steady.clear()
    mark([])
    hint('Center the cube inside the guide')
    return
  }
  const input = views.map(v=>({...v,samples:v.samples.map(hsv)}))
  const frame = session.locate(input,orientation)
  mark(views,frame?.parts)
  if (!frame) {
    steady.clear()
    hint('Show two clear centers together')
    return
  }
  lastSeen = now
  if (session.live && steady.rotatingLayer(frame,now)) return
  const settled = steady.select(frame,now,session.live)
  // Follow normal motion immediately. A large jump in the center frame
  // can be a middle slice. Apply it together with the validated state so
  // the renderer can animate the slice without first rolling the body.
  const jump = session.live && cameraPose && distance(cameraPose.orientation,frame.orientation)>.65
  if (!jump || settled) {
    cameraPose = {orientation:frame.orientation,size,focal}
    if (!jump || accepted===settled?.key) showCube(frame)
  }
  const blocked = views.some(v=>v.uncertain.length) || frame.parts.some(v=>v.bad.length)
  const warning = 'Uncover the marked squares or tilt slightly'
  if (!settled) {
    hint(blocked ? warning : 'Hold steady…')
    return
  }
  if (accepted === settled.key) {
    if (blocked) hint(warning)
    else if ($('hint').textContent === 'Hold steady…') hint()
    return
  }
  const result = session.accept(settled)
  if (result.started) cameraPose.orientation = session.orientation
  accepted = settled.key
  refresh()
  if (result.invalid || result.recover) {
    accepted = ''
    steady.clear()
    hint('Check the requested center color')
  } else if (result.ask) {
    hint(`Show the ${session.names[result.ask]} center`)
  } else if (blocked || result.uncertain) {
    hint(warning)
  } else if (result.wrongFace || result.duplicate) {
    hint(result.duplicate ? 'Already scanned · Show a new face' : 'Check the requested face')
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
  // Keep a single frame in flight. Count processing time toward the
  // frame interval so slow devices always resume with the newest image.
  nextCapture = performance.now()+1000/30
  const w = video.videoWidth, h = video.videoHeight
  const scale = Math.max(video.clientWidth/w,video.clientHeight/h)
  const vw = video.clientWidth/scale, vh = video.clientHeight/scale
  const width = Math.round(sample.height*vw/vh)
  if (sample.width!==width) {
    sample.width = width
    $('marks').setAttribute('viewBox',`0 0 ${width} ${sample.height}`)
  }
  ctx.drawImage(video,(w-vw)/2,(h-vh)/2,vw,vh,0,0,width,sample.height)
  const frame = ctx.getImageData(0,0,width,sample.height)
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
  accepted = ''
  lastSeen = 0
  steady.clear()
  $('screen').classList.remove('active')
  mark([])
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
      timer = setTimeout(capture,Math.max(0,nextCapture-performance.now()))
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
  cameraPose = null
  mark([])
  accepted = ''
  lastSeen = 0
  steady.clear()
  hint()
  refresh()
}
window.addEventListener('pagehide',stop)
navigator.mediaDevices?.addEventListener?.('devicechange',() => cameras().catch(() => {}))
cameras().catch(() => {})
refresh()
