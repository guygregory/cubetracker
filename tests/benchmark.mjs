import {detect} from '../src/detect.mjs'
import {VisionTracker} from '../src/track.mjs'
import {cv,measure,scenes,sequence} from './sequences.mjs'

// Run the two paths on identical images. Exclude painting, ground truth
// comparisons and OpenCV startup from the per-frame processing time.
const tracker = new VisionTracker(cv)
const paths = {
  detect:image=>detect(cv,image),
  track:(image,now)=>tracker.detect(image,now)
}
const totals = Object.fromEntries(Object.keys(paths).map(key=>[key,[]]))
const quantile = (a,q)=>a.sort((x,y)=>x-y)[Math.floor(q*a.length)]?.toFixed(1)
const stats = records=>{
  const times = records.map(v=>v.elapsed)
  const visible = records.filter(v=>v.sampled)
  const errors = visible.map(v=>v.error)
  const sum = key=>visible.reduce((total,v)=>total+v[key],0)
  return {
    frames:visible.length+'/'+times.length,
    sampled:sum('sampled'),wrong:sum('wrong'),hidden:sum('hidden'),
    medianMs:quantile(times,.5),p95Ms:quantile(times,.95),
    medianPx:quantile(errors,.5),p95Px:quantile(errors,.95)
  }
}

for (const {image,now} of sequence(scenes.still,5))
  for (const run of Object.values(paths)) run(image,now)
const rows = {}
for (const [name,scene] of Object.entries(scenes)) {
  tracker.clear()
  const start = totals.track.length
  for (const sample of sequence(scene)) for (const [path,run] of Object.entries(paths)) {
    const t = performance.now()
    const reading = run(sample.image,sample.now)
    const elapsed = performance.now()-t
    const metrics = reading.missing ? {} : measure(reading,sample)
    totals[path].push({...metrics,elapsed})
  }
  rows[name] = stats(totals.track.slice(start))
}
tracker.clear()
for (const [path,records] of Object.entries(totals)) rows[path+' total'] = stats(records)
console.table(rows)
