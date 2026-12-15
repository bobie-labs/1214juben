const agency='国家广播电视总局'
const checked='2026-12-15'

const catalog=[
  {
    id:'CN-20261201', market:'CN', issuer:agency, scope:'平台推荐和分发', published:'2026-12-01',
    title:'国家广播电视总局召开微短剧专项治理推进会', subject:'写穿越，先想清楚它有何不同',
    text:'推进会提出降低穿越等内容占比、避免扎堆推荐。仅据这次会议，不能推断全国禁止创作穿越题材。',
    action:'保留读者想看主角扳回一局的心情，试着换掉观众已经猜到的获胜方式。另查目标平台收稿说明。',
    url:'https://www.nrta.gov.cn/col/col112/art/2026/art_b3d6552e972a4bdaaf1143659e9e9fd7.html',
    version:'9dc5946023e3ed1438f7e5b1da3790538919e77cc6b81b7278d5f33f8ca4e0d1',
  },
  {
    id:'CN-20261128', market:'CN', issuer:agency, scope:'红果作品与机构处置', published:'2026-11-28',
    title:'网络视听节目不良传播行为治理典型案例',
    subject:'红果的通报里，哪些事能查实',
    text:'红果因不良价值观导向拦截和处置《1**机》等作品。通报没说哪场戏有问题，也没说这部剧是否下架。另有机构因制作上传严重违背家庭伦理道德的内容被要求限期整改，期间审核从严。通报未将两件事关联，也没有禁止某一题材。',
    action:'试写一场家人对质的戏。姐姐把能证明自己清白的收据递到父亲面前，瞥见上面妹妹的签名，又把纸折回掌心，让观众看见她放弃当场辩白的代价。',
    url:'https://www.nrta.gov.cn/col/col114/art/2026/art_ffde1ff68d7d48038fd4838b3b7baba5.html',
    version:'fba9497c6388bc752ae0b6ff4b3b01f6c519d24c5f48de48dc17d274ece03176',
  },
  {
    id:'CN-20261106', market:'CN', issuer:agency, scope:'片名和宣推', published:'2026-11-06',
    from:'2026-11-01', until:'2026-12-31',
    title:'国家广播电视总局部署开展新一轮微短剧专项治理工作', subject:'片名能让人想看，也要对得上戏',
    text:'本轮专项治理涉及低俗片名和宣推、同一剧集改名后反复播出。专项结束后仍需查后续要求。',
    action:'用人物真的要做的选择来起名。准备改名重发时，先核对发行记录和平台要求。',
    url:'https://www.nrta.gov.cn/art/2026/11/6/art_114_74410.html',
    version:'9c8ce8b78c1b3d4eb096862346ad8d860bdbea9545e52c5d054045c62bbf0a6d',
  },
  {
    id:'CN-20260731', market:'CN', issuer:agency, scope:'适用该办法的微短剧', published:'2026-07-31',
    from:'2026-09-01', title:'国家广播电视总局令第16号：《微短剧发展管理办法》',
    subject:'外文台词和宣传语，交稿前再看一眼',
    text:'《微短剧发展管理办法》第 26 条涉及外文标题、台词等添加中文字幕，第 28 条要求推广信息与剧集内容相适配。',
    action:'把外文台词连同中文意思交给制作方。检查预告中承诺的反转能否在正片找到。',
    url:'https://www.nrta.gov.cn/art/2026/7/31/art_1588_73827.html',
    version:'20d61037615de46a1c4977e2c14d8a7f4f7615e3ba0b5859c1a87c6f82e1b422',
  },
  {
    id:'TT-AIGC', market:'NA', issuer:'TikTok 帮助中心', scope:'仅限 TikTok 成片发布',
    title:'AI-generated content', subject:'拟真的 AI 画面和声音要留意标注',
    text:'TikTok 要求为含逼真图像、音频或视频的 AI 生成内容加标注。不能直接套用到文字剧本或 PineDrama 的收稿。',
    action:'在制作备注标出拟真合成画面和声音，发布前核对平台当前标注选项。',
    url:'https://support.tiktok.com/en/using-tiktok/creating-videos/ai-generated-content?gn=1',
  },
]

export function notices(market,on) {
  if (on<checked) return []
  return catalog.filter(n=>n.market===market && (!n.published || n.published<=on))
    .map(n=>({...n,checked}))
}
