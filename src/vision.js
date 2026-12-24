// Frames never leave this dedicated worker. Return only the camera pose,
// projection, quality flags and nine color samples per visible face.
importScripts('../vendor/opencv.js')

async function ready() {
  const {detect} = await import('./detect.mjs')
  self.onmessage = ({data}) => {
    try { self.postMessage(detect(cv,data)) }
    catch (err) { self.postMessage({error:String(err)}) }
  }
  self.postMessage({ready:true})
}
function start() {
  ready().catch(error=>self.postMessage({error:String(error)}))
}
if (cv.Mat) start()
else cv.onRuntimeInitialized = start
