import { Session, SteadyViews } from './session.mjs'
import { Replica } from './render.mjs'
import { hsv } from './colors.mjs'
import { GuideFilter, MotionFilter, StableText } from './stability.mjs'
import { distance } from './geometry.mjs'

const $ = id => document.getElementById(id)
const video = document.querySelector('video')
const preview = $('preview')
const feed = $('feed')
const camera = feed.getContext('2d',{alpha:false,willReadFrequently:true})
const canvas = $('replica')
const replica = new Replica(canvas)
const sample = document.createElement('canvas')
sample.height = 360
const ctx = sample.getContext('2d',{alpha:false,willReadFrequently:true})
const demo = ['white','red','blue','yellow','orange','green'].flatMap(c => Array(9).fill(c))
const initial = $('instruction').textContent
const checkingHint = 'Hold still to check the dashed square'
const mobile = matchMedia('(max-width: 740px)')
const intro = document.querySelector('.intro')
const panels = document.querySelector('.panels')
let session = new Session()
let rear = false
let stream, worker, lastDevice, fallback, nextFrame, ready = false
let busy = false, loading = false
const steady = new SteadyViews()
const motion = new MotionFilter()
const guides = new GuideFilter()
const feedback = new StableText()
const faceCaption = new StableText()
let settledHint = ''
let lastSeen = 0, nextCapture = 0, correctedUntil = 0, accepted = '', rejected = ''
let cameraPose = null
let trackingRotation, discardFrame = false, exiting = false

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
  const scanning = session.hasScan
  setText('title',!stream && scanning ? 'Camera paused' : review.length ? 'Recheck scan' : live ? 'Live tracking' : 'Scan your cube')
  setText('instruction',stream ? session.instruction($('flip').checked) :
    scanning ? 'Start the camera to continue from your saved position.' : initial)
  setText('count',String(count))
  document.querySelectorAll('.meter span').forEach((el,i) => el.classList.toggle('done',i<count))
  setText('status',!scanning ? 'Preview' : !stream ? 'Paused' :
    review.length || ask ? 'Checking' : live ? 'Live' : 'Scanning')
  $('status').className = !scanning || !stream ? '' : live && !ask ? 'live' : 'scanning'
  caption($('marks').childElementCount/9)
  const stickers = session.display(rear)
  const inferred = session.inferred.filter(Boolean).length
  $('inferred').hidden = !inferred
  setText('inferred',inferred+' inferred')
  showCube()
  canvas.setAttribute('aria-label', scanning || stream ?
    `3D cube, ${rear ? 'rear' : 'front'} view. Facing you: ${stickers.slice(18,27).join(', ')}` : 'Example of a solved cube')
  $('front').setAttribute('aria-pressed',!rear)
  $('rear').setAttribute('aria-pressed',rear)
}

function showCube() {
  // Only paint samples that survived the per-face stability check. A
  // single glare patch or a finger must not flash on an unscanned face.
  const colors = session.hasScan || stream ? session.stickers : demo
  replica.show(colors,session.tracker?.view.state,session.names,cameraPose,rear,!!stream,session.inferred)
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
  for (const [j,{vertices,bad,checking}] of views.entries()) {
    for (let i=0;i<9;i++) {
      const el = marks.children[9*j+i]
      const p = i+Math.floor(i/3)
      const points = [p,p+1,p+5,p+4].map(k=>vertices[k].map(Math.round).join(',')).join(' ')
      if (el.getAttribute('points')!==points) el.setAttribute('points',points)
      el.classList.toggle('bad',bad.includes(i))
      el.classList.toggle('checking',checking===i)
    }
  }
}

function resetReadings() {
  trackingRotation = undefined
  discardFrame = !!worker && !ready
  exiting = false
  worker?.postMessage(null)
  accepted = rejected = settledHint = ''
  session.check = null
  lastSeen = 0
  correctedUntil = 0
  steady.clear()
  motion.clear()
  guides.clear()
  feedback.reset()
  mark([])
  hint()
}

function receive({views,orientation,size,focal,center,lens,missing,tracked,poseOnly,at:now}) {
  const suggest = (text,delay=260) => {
    const message = feedback.update(text,now,delay)
    if (now>=correctedUntil) hint(message)
  }
  if (!tracked) trackingRotation = undefined
  const clipped = views?.some(v=>v.clipped?.length)
  const input = !missing && views.map(v=>({...v,samples:v.samples.map(hsv)}))
  let frame = input && !poseOnly && session.locate(input,orientation)
  if (poseOnly || (clipped && frame?.conflict))
    frame = session.continuation(views,orientation,trackingRotation)
  if (session.check && (frame?.correction?.index!==session.check.index ||
      frame.correction.color!==session.check.color)) session.check = null
  if (!frame) {
    // Clear the last sliver promptly on exit. A brief obstruction over
    // the middle of the image still gets the usual dropout tolerance.
    if (lastSeen && now-lastSeen<(exiting ? 100 : 310)) return
    rejected = ''
    steady.clear()
    motion.clear()
    guides.clear()
    mark([])
    suggest(missing ? 'Center the cube inside the guide' : 'Show two clear centers together')
    return
  }
  // Never steer the camera pose or save a subset of a contradictory
  // reading. Only a sustained conflict should prompt a fresh scan.
  if (frame.conflict) {
    const settled = steady.select(frame,now,false)
    if (settled?.parts.length===frame.parts.length && rejected!==settled.key) {
      const result = session.accept(settled)
      steady.clear()
      accepted = ''
      rejected = result.conflict ? settled.key : ''
      if (!result.conflict) {
        motion.clear()
        guides.clear()
        cameraPose = {orientation:session.orientation,size,focal}
        mark([])
        refresh()
        return
      }
      refresh()
    }
    if (!lastSeen || now-lastSeen>310) {
      guides.clear()
      mark([])
      suggest('Grid conflicts with the cube. Show two clear faces.')
    }
    return
  }
  if (session.live && steady.rotatingLayer(frame,now)) return
  frame.tracked = tracked && frame.rotation===trackingRotation && now-lastSeen<300
  const pose = motion.update({orientation:frame.orientation,size,focal,center,tracked:frame.tracked},now)
  if (!pose) {
    if (!lastSeen || now-lastSeen>400) {
      guides.clear()
      mark([])
      suggest('Hold steady…',520)
    }
    return
  }
  lastSeen = now
  exiting = clipped && frame.poseOnly
  const visible = guides.update(frame,lens,now)
  mark(visible)
  const edgeHint = 'Bring the cube back into view'
  if (frame.poseOnly) {
    steady.clear()
    cameraPose = pose
    showCube()
    suggest(clipped ? edgeHint : 'Uncover a center square')
    return
  }
  session.follow(frame)
  if (!frame.correction) trackingRotation = frame.rotation
  const blocked = visible.some(v=>v.bad.length)
  const warning = clipped ? edgeHint : 'Uncover the marked squares or tilt slightly'
  const settled = steady.select(frame,now,session.live)
  // A large jump in the center frame can be a middle slice. Apply it
  // together with the validated state to avoid rolling the body first.
  const jump = session.live && cameraPose && distance(cameraPose.orientation,pose.orientation)>.65
  if (!jump || settled) cameraPose = pose
  // Holding the very same isolated view is not a fresh recheck.
  if (settled && !frame.correction && settled.parts.length===1 && rejected===settled.key) {
    suggest('Tilt to include a neighboring face')
    return
  }
  if (!settled || accepted===settled.key) {
    if (!jump || settled) showCube()
    if (frame.correction) suggest(checkingHint,130)
    else if (blocked) suggest(warning)
    else if (settled) suggest(settledHint)
    else suggest('Hold steady…',520)
    return
  }

  const result = session.accept(settled)
  rejected = ''
  if (result.checking) {
    // The next reading must pass its own stability interval, even if
    // the user holds exactly the same view throughout the check.
    accepted = ''
    steady.clear()
    suggest(checkingHint,130)
    return
  }
  if (result.started && session.orientation!==settled.orientation) {
    // Validation uniquely resolved the roll of a previously isolated face.
    cameraPose = {...cameraPose,orientation:session.orientation}
    motion.clear()
  }
  accepted = settled.key
  refresh()
  settledHint = ''
  if (result.invalid || result.recover || result.conflict) {
    accepted = ''
    steady.clear()
    settledHint = 'Check the requested center color'
  } else if (result.ask) {
    settledHint = `Show the ${session.names[result.ask]} center`
  } else if (result.corrected) {
    // Give the correction a moment on screen even when another tile
    // is still covered and will need its own prompt.
    hint('Sticker corrected to '+settled.correction.color)
    correctedUntil = now+1550
  } else if (result.rechecked) {
    settledHint = 'Face confirmed'
  } else if (result.wrongFace || result.duplicate) {
    settledHint = result.duplicate ? 'Already scanned · Show a new face' : 'Check the requested face'
  }
  suggest(blocked || result.uncertain ? warning : settledHint)
}

// Mobile browsers can letterbox the native video layer independently
// of videoWidth/videoHeight. Display the same pixels we give to vision.
let crop
// Measuring the panel after every guide update can force a synchronous
// layout on the camera path. Only remeasure when its size changes.
new ResizeObserver(()=>{ crop = null }).observe(preview)
function videoCrop() {
  const w = video.videoWidth, h = video.videoHeight
  if (crop?.w===w && crop.h===h && crop.ratio===devicePixelRatio) return crop.rect
  const {width,height} = preview.getBoundingClientRect()
  if (!width || !height) return
  const scale = Math.max(width/w,height/h)
  const vw = width/scale, vh = height/scale
  video.style.width = w*scale+'px'
  video.style.height = h*scale+'px'
  feed.height = Math.min(960,Math.ceil(vh),Math.max(sample.height,Math.round(height*devicePixelRatio)))
  feed.width = Math.round(feed.height*vw/vh)
  sample.width = Math.round(sample.height*vw/vh)
  $('marks').setAttribute('viewBox',`0 0 ${sample.width} ${sample.height}`)
  crop = {w,h,ratio:devicePixelRatio,rect:[(w-vw)/2,(h-vh)/2,vw,vh]}
  return crop.rect
}

function capture(now) {
  if (!stream) return
  nextFrame = video.requestVideoFrameCallback ?
    video.requestVideoFrameCallback(capture) : requestAnimationFrame(capture)
  if (video.readyState<2 || !video.videoWidth || !video.videoHeight) return
  // While OpenCV compiles, leave time for the worker and still show
  // enough preview frames to line up the cube.
  if (loading && now<nextCapture) return
  const rect = videoCrop()
  if (!rect) return
  camera.drawImage(video,...rect,0,0,feed.width,feed.height)
  if (loading) nextCapture = now+100
  // Keep the preview moving independently of a slower vision worker.
  // Sample only the newest frame when the previous one is finished.
  if (!ready || now+3<nextCapture) return
  ready = false
  nextCapture = Math.max(now,nextCapture)+1000/30
  const {width,height} = sample
  const direct = feed.width===width && feed.height===height
  if (!direct) ctx.drawImage(feed,0,0,width,height)
  const frame = (direct ? camera : ctx).getImageData(0,0,width,height)
  // Use the capture time for motion and stability. A slow first solve
  // followed by a fast update can otherwise look like a single instant.
  worker.postMessage({frame,at:now},[frame.data.buffer])
}

function stop(switching=false) {
  if (nextFrame!=null) {
    if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(nextFrame)
    else cancelAnimationFrame(nextFrame)
    nextFrame = null
  }
  nextCapture = 0
  camera.clearRect(0,0,feed.width,feed.height)
  // A camera switch clears the optical reference via resetReadings().
  // Keep the compiled OpenCV runtime warm until the camera is stopped.
  if (worker && !switching) {
    worker.onmessage = worker.onerror = null
    worker.terminate()
    worker = null
    ready = loading = false
  }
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

function prepareVision() {
  if (worker) return
  loading = true
  hint('Loading local vision… Hold the first face still')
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
    if (data.ready) {
      loading = false
      nextCapture = 0
      hint()
    } else if (!discardFrame) receive(data)
    discardFrame = false
    ready = true
  }
}

async function start(device) {
  if (busy) return
  busy = true
  fallback = lastDevice && lastDevice !== device ? lastDevice : ''
  stop(true)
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
    // Load vision while the browser opens the selected camera.
    prepareVision()
    const current = worker
    const opened = await navigator.mediaDevices.getUserMedia({ audio:false, video:{
      width:{ideal:1280},height:{ideal:960},...(device && {deviceId:{exact:device}})
    }})
    // Vision could have failed or the page closed during a permission prompt.
    if (current!==worker) {
      opened.getTracks().forEach(track=>track.stop())
      return
    }
    stream = opened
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
    capture(performance.now())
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
$('stop').onclick = () => stop()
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
window.addEventListener('pagehide',()=>stop())
navigator.mediaDevices?.addEventListener?.('devicechange',() => cameras().catch(() => {}))
cameras().catch(() => {})
refresh()
