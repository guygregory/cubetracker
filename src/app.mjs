import { Session, SteadyViews } from './session.mjs'
import { Replica } from './render.mjs'
import { hsv } from './colors.mjs'
import { GuideFilter, MotionFilter, StableText } from './stability.mjs'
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
const motion = new MotionFilter()
const guides = new GuideFilter()
const feedback = new StableText()
const faceCaption = new StableText()
let settledHint = ''
let lastSeen = 0, nextCapture = 0, accepted = ''
let cameraPose = null

function positionInstructions() {
  // Keep the current step next to the camera even when scrolled to the replica.
  const inPanel = mobile.matches && !!stream
  if (inPanel && intro.previousElementSibling !== $('screen')) $('screen').after(intro)
  if (!inPanel && intro.nextElementSibling !== panels) panels.before(intro)
}
mobile.addEventListener('change',positionInstructions)

function setText(id,text) {
  const el = $(id)
  if (el.textContent!==text) el.textContent = text
}

function refresh() {
  positionInstructions()
  const {live,count,review,ask} = session
  setText('title',!stream && count ? 'Camera paused' : review.length ? 'Recheck scan' : live ? 'Live tracking' : 'Scan your cube')
  setText('instruction',stream ? session.instruction($('flip').checked) :
    count ? 'Start the camera to continue from your saved position.' : initial)
  setText('count',String(count))
  document.querySelectorAll('.meter span').forEach((el,i) => el.classList.toggle('done',i<count))
  setText('status',!count ? 'Preview' : !stream ? 'Paused' :
    review.length || ask ? 'Checking' : live ? 'Live' : 'Scanning')
  $('status').className = !count || !stream ? '' : live && !ask ? 'live' : 'scanning'
  caption($('marks').childElementCount/9)
  const stickers = session.display(rear)
  showCube()
  canvas.setAttribute('aria-label', count || stream ?
    `3D cube, ${rear ? 'rear' : 'front'} view. Facing you: ${stickers.slice(18,27).join(', ')}` : 'Example of a solved cube')
  $('front').setAttribute('aria-pressed',!rear)
  $('rear').setAttribute('aria-pressed',rear)
}

function showCube() {
  // Only paint samples that survived the per-face stability check. A
  // single glare patch or a finger must not flash on an unscanned face.
  const colors = session.count || stream ? session.stickers : demo
  replica.show(colors,session.tracker?.view.state,session.names,cameraPose,rear,!!stream)
}

function hint(text='') {
  if ($('hint').textContent !== text) {
    $('hint').hidden = !text
    $('hint').textContent = text
  }
}

function caption(count) {
  // Let the outlines follow motion without narrating every glimpse of a
  // narrow edge. Acquisition and loss were already checked by receive().
  const current = count ? count+(count===1 ? ' face in view' : ' faces in view') : ''
  if (!current || !faceCaption.value) faceCaption.reset(current)
  const visible = faceCaption.update(current,performance.now(),200)
  const text = stream && visible && !rear ? visible :
    !session.count ? 'Waiting for first face' : rear ? 'Opposite the camera' : 'Facing the camera'
  setText('caption',text)
}

function mark(views) {
  caption(views.length)
  const marks = $('marks')
  $('guide').classList.toggle('detected',!!views.length)
  while (marks.childElementCount>9*views.length) marks.lastChild.remove()
  while (marks.childElementCount<9*views.length)
    marks.append(document.createElementNS('http://www.w3.org/2000/svg','polygon'))
  for (const [j,{vertices,bad}] of views.entries()) {
    for (let i=0;i<9;i++) {
      const el = marks.children[9*j+i]
      const p = i+Math.floor(i/3)
      const points = [p,p+1,p+5,p+4].map(k=>vertices[k].map(Math.round).join(',')).join(' ')
      if (el.getAttribute('points')!==points) el.setAttribute('points',points)
      el.classList.toggle('bad',bad.includes(i))
    }
  }
}

function resetReadings() {
  accepted = settledHint = ''
  lastSeen = 0
  steady.clear()
  motion.clear()
  guides.clear()
  feedback.reset()
  mark([])
  hint()
}

function receive({views,orientation,size,focal,center,missing}) {
  const now = performance.now()
  const suggest = (text,delay=260) => hint(feedback.update(text,now,delay))
  const input = !missing && views.map(v=>({...v,samples:v.samples.map(hsv)}))
  const frame = input && session.locate(input,orientation)
  if (!frame) {
    if (lastSeen && now-lastSeen<310) return
    steady.clear()
    motion.clear()
    guides.clear()
    mark([])
    suggest(missing ? 'Center the cube inside the guide' : 'Show two clear centers together')
    return
  }
  if (session.live && steady.rotatingLayer(frame,now)) return
  const pose = motion.update({orientation:frame.orientation,size,focal,center},now)
  if (!pose) {
    if (!lastSeen || now-lastSeen>400) {
      guides.clear()
      mark([])
      suggest('Hold steady…',520)
    }
    return
  }
  lastSeen = now
  session.follow(frame)
  const visible = guides.update(frame.parts,now)
  mark(visible)
  const blocked = visible.some(v=>v.bad.length)
  const warning = 'Uncover the marked squares or tilt slightly'
  const settled = steady.select(frame,now,session.live)
  // A large jump in the center frame can be a middle slice. Apply it
  // together with the validated state to avoid rolling the body first.
  const jump = session.live && cameraPose && distance(cameraPose.orientation,pose.orientation)>.65
  if (!jump || settled) cameraPose = pose
  if (!settled || accepted===settled.key) {
    if (!jump || settled) showCube()
    if (blocked) suggest(warning)
    else if (settled) suggest(settledHint)
    else suggest('Hold steady…',520)
    return
  }

  const result = session.accept(settled)
  if (result.started && session.orientation!==settled.orientation) {
    // Validation uniquely resolved the roll of a previously isolated face.
    cameraPose = {...cameraPose,orientation:session.orientation}
    motion.clear()
  }
  accepted = settled.key
  refresh()
  settledHint = ''
  if (result.invalid || result.recover) {
    accepted = ''
    steady.clear()
    settledHint = 'Check the requested center color'
  } else if (result.ask) {
    settledHint = `Show the ${session.names[result.ask]} center`
  } else if (result.wrongFace || result.duplicate) {
    settledHint = result.duplicate ? 'Already scanned · Show a new face' : 'Check the requested face'
  }
  suggest(blocked || result.uncertain ? warning : settledHint)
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
  resetReadings()
  $('screen').classList.remove('active')
  $('overlay').hidden = false
  $('stop').hidden = true
  $('start').querySelector('span').textContent = 'Start camera'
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
      if (data.ready) hint()
      else receive(data)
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
  resetReadings()
  refresh()
}
window.addEventListener('pagehide',stop)
navigator.mediaDevices?.addEventListener?.('devicechange',() => cameras().catch(() => {}))
cameras().catch(() => {})
refresh()
