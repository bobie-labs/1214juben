// 只保留独立设计的可证伪练习。候选通过盲评之后才发布。
export const methods = [
  {
    id: 'K01', version: 1, status: 'candidate', markets: ['CN'],
    source: '女频男频 · 爽点设计与逻辑校验 / 反转代价对照题',
    tasks: ['ideas', 'outline', 'episode', 'review'], topics: ['选择', '代价', '能力', '金手指', '系统', '翻盘', '帮忙'],
    title: '赢了这一场，要兑现什么承诺？',
    technique: '观众知道他能赢时，让观众先看见两件他都想保住的东西。让一次帮忙救下其中一件，同时改变他和另一个人的关系。下一场从他如何兑现承诺起笔。',
    check: '去掉能力的奇观后，观众还能说出他必须选谁、为什么难选吗？',
    avoid: '此处只需要一个短暂的安慰或痛快的胜利时，别临时加代价抵消它。',
  },
  {
    id: 'K02', version: 1, status: 'candidate', markets: ['CN', 'NA'],
    source: '剧本创作 · dialogue 与 doctor / 知情范围对照题',
    tasks: ['characters', 'episode', 'review', 'polish'], topics: ['秘密', '知情', '妹妹', '隐瞒', '动机', '潜台词', '台词'],
    title: '说一件事，手上护着另一件',
    technique: '分别写清当事人知道什么、对面只能看到什么。让一个小动作露出不合常理的在意。旁观者可以误会、试探，却不能直接说出尚未获悉的答案。',
    check: '遮住解释心情的句子，还能看出谁在冒险、谁只是在猜吗？',
    avoid: '双方已经公开摊牌，或观众还缺理解因果的关键一步时，直说更好。',
  },
  {
    id: 'K03', version: 1, status: 'candidate', markets: ['NA'],
    source: '海外短剧 · villain-design 与 writing-craft / 本土场面对照题',
    tasks: ['ideas', 'characters', 'outline', 'episode', 'review'], topics: ['尊严', '选择', '羞辱', '工作', '信任', '反派'],
    title: '让围观者的反应说出真正的损失',
    technique: '先弄清反方也在保护什么。把冲突放在当地读者熟悉的场合，用旁人撤回一次具体的信任，检验这次公开选择的代价。对白跟着人物关系走。',
    check: '只看场面、不读背景注释，能理解反方为何不退、主角可能失去什么吗？',
    avoid: '作者刻意保留的文化经历不应换掉。不要用另一种刻板印象替代原场面。',
  },
]
