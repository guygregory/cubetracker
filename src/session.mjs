import { faces, scanOrder, pose, project, opposite, top, valid, Tracker } from './model.mjs'
import { label, classify } from './colors.mjs'

export class Session {
  constructor() {
    this.scans = {}
    this.names = {}
    this.current = 'F'
    this.review = []
    this.returnFront = false
    this.tracker = null
    this.ask = null
  }

  get count() { return Object.keys(this.scans).length }
  get live() { return !!this.tracker && !this.review.length }
  get refs() { return Object.fromEntries(Object.entries(this.scans).map(([f,s]) => [f,s[4]])) }

  instruction(mirrored) {
    if (this.review.length) {
      const f = this.review[0]
      return `Show the ${this.names[f]} center with ${this.names[top[f]]} on top. Hold all layers still.`
    }
    if (this.ask) return `Show the ${this.names[this.ask]} center with ${this.names[top[this.ask]]} on top to check the last turn.`
    if (this.live) return 'Turn one layer at a time. Hold each new view steady inside the guide.'
    if (!this.count) return 'Fit one face inside the guide. Hold it steady without twisting any layers.'
    if (this.count < 4) {
      const direction = mirrored ? 'right' : 'left'
      return `Rotate the whole cube so the ${this.names[this.current]} center moves ${direction} in the preview. Keep the same face on top.`
    }
    if (this.returnFront) return `Rotate once more to show the original ${this.names.F} center. Keep the same face on top.`
    if (this.count === 4) return `Tilt the top toward the camera. Keep the ${this.names.F} side below it.`
    return `Tilt the other way to show the bottom. Keep the ${this.names.F} side above it.`
  }

  display(rear) {
    if (this.tracker) {
      const {state, rotation} = this.tracker.view
      return project([...state].map(f => this.names[f]), rotation, rear)
    }
    const stickers = faces.flatMap(f => this.scans[f]?.map(label) || Array(9).fill('blank'))
    return project(stickers, pose[this.current], rear)
  }

  observe(samples) {
    if (this.live) {
      const {grid, uncertain} = classify(samples, this.refs)
      if (uncertain.length) return { uncertain }
      const result = this.tracker.observe(grid)
      this.ask = result.ask
      if (result.recover) this.review = [...scanOrder]
      return result
    }

    const name = label(samples[4])
    if (this.review.length) {
      const f = this.review[0]
      if (this.names[f] !== name) return { wrongFace:true }
      this.scans[f] = samples
      this.current = f
      this.review.shift()
      if (this.review.length && this.tracker) return {}
    } else {
      if (this.returnFront) {
        if (this.names.F !== name) return { wrongFace:true }
        this.returnFront = false
        this.current = 'F'
        return {}
      }
      if (Object.values(this.names).includes(name)) return { duplicate:true }
      const f = scanOrder[this.count]
      const other = { B:'F', L:'R', D:'U' }[f]
      if ((other && opposite[name] !== this.names[other]) ||
          (f === 'R' && opposite[name] === this.names.F)) return { wrongFace:true }
      this.current = f
      this.names[f] = name
      this.scans[f] = samples
      if (this.count === 4) this.returnFront = true
      if (this.count < 6) return {}
    }
    return this.validate()
  }

  validate() {
    const readings = faces.map(f => ({f,...classify(this.scans[f],this.refs)}))
    const state = readings.map(r => r.grid).join('')
    if (valid(state) && readings.every(r => !r.uncertain.length)) {
      this.review = []
      this.tracker = new Tracker(state,pose[this.current])
      return { started:true }
    }
    if (this.review.length) return {}
    const excess = faces.filter(f => state.split(f).length > 10)
    // Recheck the most ambiguous faces first. If the problem is orientation
    // or parity there may be no weak color, so walk all faces in turn.
    for (const r of readings) {
      r.score += 100*r.uncertain.length + 5*[...r.grid].filter(f => excess.includes(f)).length
    }
    this.review = readings.sort((a,b) => b.score-a.score).map(r => r.f)
    return { invalid:true }
  }
}
