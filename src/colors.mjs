// Hue is much more stable than RGB under shadows. Use saturation for white,
// and retain a little brightness information to reject deep shadows.
export function hsv([r,g,b]) {
  const v = Math.max(r,g,b)
  const d = v - Math.min(r,g,b)
  const h = !d ? 0 : v === r ? (g-b)/d : v === g ? 2+(b-r)/d : 4+(r-g)/d
  return [(60*h+360)%360, v ? d/v : 0, v]
}

export function label([h,s]) {
  if (s < .28) return 'white'
  if (h < 14 || h > 315) return 'red'
  if (h < 40) return 'orange'
  if (h < 78) return 'yellow'
  if (h < 175) return 'green'
  return 'blue'
}

export function distance([h,s,v],[other,sat,value]) {
  const delta = Math.abs(h-other)
  const hue = Math.min(delta,360-delta)
  if (Math.min(s,sat) < .28) return 100*Math.abs(s-sat) + Math.abs(v-value)/18
  return Math.hypot(hue, 13*(s-sat), (v-value)/22)
}

export function classify(samples, references) {
  const uncertain = []
  const scores = []
  const grid = samples.map((sample,i) => {
    const ranked = Object.entries(references).map(([f,c]) => [f,distance(sample,c)])
      .sort((a,b) => a[1]-b[1])
    const [f, score] = ranked[0]
    const margin = ranked[1][1]-score
    if (score > 32 || margin < 3) uncertain.push(i)
    scores.push(score + Math.max(0,12-margin))
    return f
  }).join('')
  return {grid, uncertain, score:Math.max(...scores)}
}
