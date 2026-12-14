const paths = {
  home: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z',
  books: 'M4 4h6v16H4zM10 4h4v16h-4M15 5l4-1 3 15-4 1zM5 8h4',
  idea: 'M7 16c0-3-3-3-3-7a8 8 0 1 1 16 0c0 4-3 4-3 7ZM9 19h6m-5 3h4M9 8c0-1 1-2 3-2',
  people: 'M16 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm3-3q5 3 0 7m1 4q4 1 3 6',
  outline: 'M3 5h6v5H3zM6 10v9h6M6 14h6M12 12h9v4h-9zm0 5h9v4h-9z',
  film: 'M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9l-1-5 18-2 1 4-18 3ZM7 4l3 3m3-4 3 3',
  world: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2q-8 10 0 20 8-10 0-20',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  add: 'M12 4v16M4 12h16',
  arrow: 'M6 18 18 6M6 6h12v12',
  back: 'm10 5-7 7 7 7M3 12h18',
  close: 'M5 5l14 14M5 19 19 5',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4 3q-1 .6-1 2m0 3v.2',
  clock: 'M3 10a9 9 0 1 1 2 8M3 4v6h6m3-4v6l4 2',
  pencil: 'M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1Zm10-10 5 5M4 15l5 5',
  monitor: 'M3 4h18v13H3zM12 17v4m-5 0h10',
  ok: 'm4 12 5 5L20 6',
  chart: 'M3 4v16h18M6 15l5-6 4 3 6-8M16 4h5v5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chat: 'M21 11a9 9 0 0 1-9 9c-2 0-3 0-5-1l-5 2 2-5a9 9 0 1 1 17-5ZM8 10h8m-8 4h5',
  save: 'M3 4h14l4 4v13H3zM7 4v6h9V4M7 21v-7h10v7',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
}
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`
export const brand = `<span class="brand"><svg viewBox="0 0 36 36" aria-hidden="true">
  <rect x="1" y="1" width="34" height="34" rx="11" fill="#101112"/>
  <path d="M10 9h16v16H10z" fill="white" transform="rotate(-10 18 17)"/>
  <rect x="12" y="11" width="15" height="15" rx="3" fill="#efff73" stroke="#101112" stroke-width="1.4"/>
  <path d="M16 15h7m-7 4h5" stroke="#101112" stroke-width="1.5"/></svg>漫剧工坊</span>`

const repeat = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('')
const spot = (x, y, r = 1.8) => `<circle cx="${x}" cy="${y}" r="${r}" fill="white" stroke="none"/>`
const figures = [
  repeat(4, i => `<ellipse cx="68" cy="35" rx="${12 + i * 15}" ry="${4 + i * 5}"/>`) + spot(68,35,3) + spot(93,22) + spot(30,42),
  repeat(5, i => `<path d="M20 51a${10+i*10} ${10+i*10} 0 0 1 ${20+i*20} 0"/>${spot(40+i*20,51)}`) + '<path d="M14 51h112" stroke-dasharray="1 4"/>' + spot(20,51),
  '<path d="M12 33h26l4-8 5 21 6-35 6 49 6-39 4 18 5-12 4 6h45"/><circle cx="100" cy="33" r="8"/>' + spot(12,33) + spot(100,33,2.8) + spot(123,33),
  '<circle cx="68" cy="33" r="27"/><circle cx="68" cy="33" r="19" stroke-dasharray="1 3"/><path d="M68 33l15-12M68 6v7"/>' + spot(68,33,3) + spot(49,14),
  repeat(32, i => `<path transform="rotate(${11.25*i} 68 34)" d="M68 28V${i%2?11:2}"/>`) + spot(68,34,5),
  '<path d="M10 36q14-20 26 0t26 0 26 0 26 0M10 36q14 20 26 0t26 0 26 0 26 0" stroke-dasharray="1 3"/><path d="M10 36c26-43 48 42 76 0s22 23 41 0"/>' + spot(10,36) + spot(86,36,2.7) + spot(127,36),
]
export const motif = i => `<svg class="motif" viewBox="0 0 136 68" aria-hidden="true">${figures[i%6]}</svg>`

const glyphs = ['0e11131519110e','040c040404040e','0e11010204081f','1e01010e01011e','02060a121f0202','1f10101e01011e','0e10101e11110e','1f010204080808','0e11110e11110e','0e11110f01010e']
export function dots(n) {
  const number = String(n)
  const shapes = [...number].map((v, col) => repeat(7, row => {
    const mask = parseInt(glyphs[v].slice(row*2, row*2+2), 16)
    return repeat(5, bit => (mask & (16>>bit))
      ? `<circle cx="${col*27+bit*4.5+2}" cy="${row*4.5+2}" r="1.73"/>` : '')
  })).join('')
  return `<svg aria-hidden="true" class="digits" viewBox="0 0 ${number.length*27-4} 31">${shapes}</svg>`
}
