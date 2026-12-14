const cn = [
  { id: 'CN-20261106', published: '2026-11-06', subject: '片名、宣推与重复发行',
    text: '取名、推广时核低俗标题及同剧改名反复播出风险。专项时段和目标平台现行要求需核对。',
    url: 'https://www.nrta.gov.cn/art/2026/11/6/art_114_74410.html' },
  { id: 'CN-20261201', published: '2026-12-01', subject: '同质化分发',
    text: '降低穿越等题材占比涉及分发和同质化治理。不能据此断言全国禁止写穿越。',
    url: 'https://www.nrta.gov.cn/col/col112/art/2026/art_b3d6552e972a4bdaaf1143659e9e9fd7.html' },
]

export function notices(market, on) {
  if (market !== 'CN') return []
  return cn.filter(n => n.published <= on).map(n => ({ ...n, scope: '中国微短剧',
    checked: '2026-12-14', status: '适用性待核', issuer: '国家广播电视总局' }))
}
