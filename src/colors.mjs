// Hue is much more stable than RGB under shadows. Use saturation for white,
// and retain a little brightness information to reject deep shadows.
export function hsv([r,g,b]) {
  const v = Math.max(r,g,b)
  const d = v - Math.min(r,g,b)
  const h = !d ? 0 : v === r ? (g-b)/d : v === g ? 2+(b-r)/d : 4+(r-g)/d
  return [(60*h+360)%360, v ? d/v : 0, v]
}

// Indoor light can tint white plastic cream, while faces in shade pick
// up a cool cast. Keep both ranges clear of saturated yellow and blue.
export const white = (h,s,v) => s<.28 ||
  (v>=130 && h>=28 && h<58 && s<.46) ||
  (v>=120 && h>=185 && h<=235 && s<.45)

// Fluorescent yellow plastic can look lime on a phone. Split yellow
// and green halfway between their nominal hues (60 and 120 degrees).
export const yellowLimit = 90

export function label([h,s,v]) {
  if (white(h,s,v)) return 'white'
  // In a shadow the phone tends to lose green before red. Orange moves
  // toward red and yellow toward orange. Shift both cuts in dim patches.
  if (h < (v<180 ? 8 : 10) || h > 315) return 'red'
  if (h < (v<135 ? 32 : 40)) return 'orange'
  if (h < yellowLimit) return 'yellow'
  if (h < 175) return 'green'
  return 'blue'
}

export function distance([h,s,v],[other,sat,value]) {
  const delta = Math.abs(h-other)
  const hue = Math.min(delta,360-delta)
  const neutral = white(h,s,v), reference = white(other,sat,value)
  if (neutral !== reference) return 45+60*Math.abs(s-sat)
  if (neutral) return 55*Math.abs(s-sat)+Math.abs(v-value)/18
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
