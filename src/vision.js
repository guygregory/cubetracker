// Frames never leave this dedicated worker. Return only the camera pose,
// projection, quality flags and nine color samples per visible face.
async function ready() {
  // Start fetching the detector modules while OpenCV initializes.
  const tracking = import('./track.mjs')
  importScripts('../vendor/opencv.js')
  const {VisionTracker} = await tracking
  if (!cv.Mat) await new Promise(resolve=>{ cv.onRuntimeInitialized = resolve })
  const tracker = new VisionTracker(cv)
  self.onmessage = ({data}) => {
    if (!data) return tracker.clear()
    try { self.postMessage({...tracker.detect(data.frame,data.at),at:data.at}) }
    catch (err) { self.postMessage({error:String(err)}) }
  }
  self.postMessage({ready:true})
}
ready().catch(error=>self.postMessage({error:String(error)}))
