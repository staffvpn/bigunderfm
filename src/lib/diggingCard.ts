import { digCode, digDate, type DigFind } from './digging'

export const CARD_W = 1080, CARD_H = 1920
const ink = '#0a0a0a', paper = '#f2eee5', acid = '#dbff3f'
const family = '"Labil", "Onest", Arial, sans-serif'
function seedFor(id: string) {
  let n = 2166136261
  for (const c of id) n = Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0
  return () => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296 }
}
function write(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, weight = 700, fill = ink, maxWidth?: number) {
  ctx.fillStyle = fill
  ctx.font = `${weight} ${size}px ${family}`
  ctx.textBaseline = 'top'
  if (maxWidth && ctx.measureText(value).width > maxWidth) {
    ctx.font = `${weight} ${Math.max(14, Math.floor(size * maxWidth / ctx.measureText(value).width))}px ${family}`
  }
  ctx.fillText(value, x, y)
}
function wrapped(ctx: CanvasRenderingContext2D, value: string, size: number, weight: number, maxWidth: number, maxLines: number): { lines: string[], size: number } {
  const text = value.toUpperCase()
  for (let fontSize = size; fontSize >= 32; fontSize -= 4) {
    ctx.font = `${weight} ${fontSize}px ${family}`
    const lines: string[] = []
    let line = ''
    for (const word of text.split(/\s+/)) {
      if (ctx.measureText(word).width > maxWidth) {
        if (line) lines.push(line)
        line = ''
        for (const char of word) {
          if (ctx.measureText(line + char).width > maxWidth && line) { lines.push(line); line = '' }
          line += char
        }
      } else {
        const candidate = line ? line + ' ' + word : word
        if (line && ctx.measureText(candidate).width > maxWidth) { lines.push(line); line = word }
        else line = candidate
      }
    }
    if (line) lines.push(line)
    if (lines.length <= maxLines) return { lines, size: fontSize }
  }
  const lines: string[] = []
  let line = ''
  ctx.font = `800 32px ${family}`
  for (const c of text) {
    if (ctx.measureText(line + c).width > maxWidth && line) { lines.push(line); line = '' }
    line += c
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    lines.length = maxLines
    while (ctx.measureText(lines[maxLines-1] + '…').width > maxWidth) lines[maxLines-1] = lines[maxLines-1].slice(0, -1)
    lines[maxLines-1] += '…'
  }
  return { lines, size: 32 }
}
function drawBlock(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, maxWidth: number, maxLines: number, fill: string) {
  const block = wrapped(ctx, text, size, 800, maxWidth, maxLines)
  block.lines.forEach((line, i) => write(ctx, line, x, y + i * block.size * 1.05, block.size, 800, fill))
}
export function drawDigCard(canvas: HTMLCanvasElement, find: DigFind) {
  canvas.width = CARD_W; canvas.height = CARD_H
  const c = canvas.getContext('2d')
  if (!c) throw new Error('Canvas unavailable')
  const random = seedFor(find.id)
  c.fillStyle = paper; c.fillRect(0,0,CARD_W,CARD_H)
  c.fillStyle = ink; c.fillRect(0,0,CARD_W,240)
  write(c, 'BIGUNDER FM', 64, 87, 100, 800, paper, 940)
  write(c, 'INDEPENDENT HIP-HOP RADIO', 65, 192, 32, 700, paper, 940)
  write(c, 'DIGGING / FIELD RECORD', 64, 294, 37, 800)
  write(c, 'ID ' + digCode(find.id), 720, 303, 28, 700, ink, 295)
  c.fillStyle = ink; c.fillRect(64,360,952,4)
  // Original, non-audio-derived stamp: a different print texture for each track.
  c.fillStyle = ink; c.fillRect(64,400,952,482)
  c.save(); c.beginPath(); c.rect(64,400,952,482); c.clip()
  c.translate(540,641)
  for(let i=0;i<42;i++){
    const r=22+i*14
    c.strokeStyle = i % 8 === 0 ? acid : paper
    c.globalAlpha = i % 8 === 0 ? .9 : .14 + random()*.32
    c.lineWidth= 2 + random()*5
    c.beginPath(); const a=random()*Math.PI*2; c.arc(0,0,r,a,a+Math.PI*(.85+random()*.85)); c.stroke()
  }
  c.restore(); c.globalAlpha=1
  c.fillStyle=acid; c.fillRect(400,575,280,132)
  write(c,'FOUND',424,609,68,800,ink,232)
  c.fillStyle=ink; c.fillRect(64,914,952,4)
  write(c, 'ARTIST', 64, 950, 30)
  drawBlock(c, find.artist, 64, 994, 116, 952, 2, ink)
  write(c, 'TRACK', 64, 1260, 30)
  drawBlock(c, find.title, 64, 1305, 76, 952, 2, ink)
  c.fillStyle=ink; c.fillRect(64,1488,952,3)
  write(c, 'FOUND ON AIR / ' + digDate(find.foundAt), 64, 1520, 31, 700, ink, 952)
  if(find.slot) write(c, find.slot.toUpperCase(), 64, 1563, 32, 800, ink, 952)
  c.fillStyle = acid; c.fillRect(0,1665,1080,255)
  write(c,'DIG DEEPER.',64,1702,103,800,ink,952)
  write(c,'BIGUNDERFM.PAGES.DEV',64,1830,43,800,ink,952)
}
