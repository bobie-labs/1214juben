# 英语母语台词语料库

> **定位**：供 SKILL v3②「角色语言指纹矩阵」与 `/review F·本土化` 使用。内设 8 类角色语言指纹矩阵 + 5 类翻译腔对照库 + 6 题材典型场景北美口语对白样本，解决 AI 台词"看着对、读着像翻译"的问题。
> **来源**：基于北美影视对白通用模式 + 公开海外短剧台词结构总结（去版权痕迹），供 /episode、/review 改写参照。
> **用法**：写对白前先看「语言指纹矩阵」锁定角色腔调；写完后用「翻译腔对照库」逐条自查；缺语感时直接从「题材场景对白样本」套结构。

---

## 一、角色语言指纹矩阵（v3② 参照表）

> 每个主要角色创建人物卡时，按此表锁定腔调，杜绝所有角色一种说话方式。
> 字段说明对应 v3② 矩阵模板：`角色｜口音/阶层标记｜句长倾向｜缩写习惯｜高频词/口头语｜情绪词范围｜禁忌用词(他绝不会说)`

| 角色类型 | 口音/阶层标记 | 句长倾向 | 缩写习惯 | 高频词/口头语 | 情绪词范围 | 禁忌用词（绝不会说） |
|---|---|---|---|---|---|---|
| **Alpha / 上位者 / 黑帮大佬** | 低沉、短句、尾音不扬；不解释不道歉 | 5-8 词为主，极短句（2-3词）占 30% | 全缩写：ain't / gotta / wanna / don't / can't；极少用完整形式 | "Listen." / "Enough." / "Mine." / "Look at me." / "Don't test me." | 愤怒用低沉非咆哮："Watch it." / "Careful."；占有欲用陈述语气而非感叹 | 绝对不说 "please" 求人、不说 "I'm sorry" 道歉（认错用行动）、不说 slang 俚语（保持权威距离） |
| **落魄底层 / 服务生 / 单亲妈妈** | 语速稍快、有自我打断；有被生活打磨的疲惫感 | 3-10 词，常中途改口（"— I mean…"） | 缩写率 90%：ain't 常用（"I ain't got nothing"） | "Look, I —" / "It's fine." / "I can handle it." / "Just… leave." | 委屈时不说"I'm sad"说"I'm tired"；愤怒咬牙切齿非咆哮 | 不说 formal 词："therefore" / "however"；不完整句子结尾用升调（不自信） |
| **年轻少女 / 大学生 / 20s 女主** | 轻快、有填充词 like；紧张时语速加快结巴 | 4-12 词，感叹句/问句占 25% | 全缩写：omg / tbh / fr (=for real) / kinda / gonna | "Oh my god." / "Are you serious?" / "Wait, what?" / "No way." / "Like, actually?" | 情绪外放：尖叫"Oh my GOD" / 震惊"NO WAY" / 哭"Please don't" | 不说"Thus…" / "Hence…"；不文绉绉；极少用长单词 |
| **冷酷反派 / 蛇蝎女配 / 大 Boss** | 慢语速、尾音拉低；每句之前停顿 1 秒；**声音不高但最吓人** | 6-12 词，但**短句穿插**制造压迫感（"Funny." 接长句） | 故意不缩写（保持精准控制感）："You do not." / "I will not." | "How precious." / "You think you're smart." / "Let's see." / "I'll enjoy this." | 不用脏话不用咆哮；讽刺用平静语气："Darling, you were never a threat." | 不说 "I'm angry" / 不提高音量；情绪越外露反派级别越低 |
| **精英霸总 / CEO / 30s 成熟男主** | 清晰、简洁、华尔街腔；极少填充词 | 6-10 词；疑问句少，多为指令 | 缩写率 60%（商务场景用完整形式，私下缩写）：I'll / I'm / don't | "Get in." / "We're done here." / "That will be all." / "Not negotiable." | 冷静下的微愠："Excuse me?"；克制的占有："You're with me." | 不说 slang；不说 "gotta" / "wanna"（保持教养，哪怕私下也是 "I have to" / "I want to"） |
| **军人士官 / 雇佣兵 / 保镖** | 粗粝、断句、命令式；几乎不用问句 | 2-6 词为主，短到像指令 | 全缩写 + 粗话：gotta / gonna / fuckin' / shit / goddamn | "Copy that." / "Stay down." / "Keep your head low." / "Move!" | 愤怒用咒骂 + 动作指令："Get the FUCK back." | 不说 "I love you" 直球（说 "I got you." / "You're safe."）；不说温柔文艺词 |
| **中年贵妇 / 豪门婆婆 / 老钱女主母亲** | 缓慢、咬字清晰、带"居高临下的礼貌"；每句结尾降调 | 8-15 词，最长的句长类型 | 故意不用缩写："I do hope you understand." / "One does not simply…" | "How… interesting." / "Tell me again, dear." / "That will not be necessary." | 讽刺极含蓄："That's a… bold choice."；愤怒 = 更慢更轻："Leave. Now." | 不说脏话；不说 common slang；绝不提高音量（音量失控 = 输了） |
| **闺蜜 / 死党 / 搞笑配角** | 语速最快、填充词最多、像真实朋友聊天 | 2-10 词，互相打断（"— and then she was like —"） | 缩写率 95%：omg / no cap / slay / fr / vibe / sus | "No WAY." / "Girl, what?" / "I'm dead." / "Tell him OFF." / "You did NOT." | 夸张外放："I WILL FIGHT HER." 非真的要打；吐槽朋友直接不绕弯 | 不说 formal 任何词；直接得近乎粗鲁（因为熟）；敢说脏话当语气词 |

---

## 二、翻译腔对照库：中式直译 → 地道北美口语

> **用法**：`/review` 查台词时逐条对照；/episode 写对白时先自查是否命中左栏模式。
> **核心原则**：北美口语 = 短句 + 动作化 + 省略 + 情绪前置 + 场景化比喻（不用抽象中文隐喻）

### 模式 1：长句拆短句 + 去掉"逻辑连接词"
| ❌ 中式直译（翻译腔） | ✅ 地道北美口语 | 改写理由 |
|---|---|---|
| "Although I have been waiting for you for three hours, I still can't believe that you actually came here to see me." | "Three hours. Waited three damn hours. And you… actually showed up?" | 中文靠连词串逻辑，英文靠停顿+强调；删除 Although/that；时间前置做情绪冲击 |
| "Because you never believed in me from the beginning, I had no choice but to prove that I was right all along." | "You never believed me. Not once. So I proved it. What now?" | 删除 Because/but 等连词；每句一个语义；结尾反问问句（更口语） |
| "I am very angry right now because you lied to my face and then acted like nothing happened." | "You lied. To my face. And then acted like nothing. I'm SO pissed." | 不说 "I am very angry"（太书面），说 "I'm so pissed"；事实前置，情绪后置爆发 |

### 模式 2：中式书面表达 → 北美口语脏话/情绪词前置
| ❌ 中式直译 | ✅ 地道改写 | 理由 |
|---|---|---|
| "This is an extremely terrible situation for all of us." | "Fuck. We are SO screwed." | "极度糟糕" = "We're so screwed" / "Shit just hit the fan"；不说书面的 extremely terrible |
| "I cannot believe the audacity you have to say these words to me." | "The NERVE. You have the goddamn NERVE to say that to my face?" | "厚颜无耻" = "the nerve"；不说 "cannot believe the audacity"（写作文） |
| "I am feeling very sad and disappointed in your behavior." | "You know what hurts the most? It's not even the lie. It's that I trusted you." | 不说 "I'm feeling sad"（小说式内心描写，不可拍）；转成**具体动作/台词对比**（trust vs lie），可拍可演 |

### 模式 3：中式礼貌/委婉 → 北美直给 + 省略主语
| ❌ 中式直译（过度礼貌） | ✅ 地道改写 | 理由 |
|---|---|---|
| "I would really appreciate it if you could please give me another chance." | "C'mon. One more chance. That's all I need." | 北美求人简洁，不说 "I would really appreciate it if you could please"（客服腔，不像哭求） |
| "Excuse me, do you think it would be possible for you to leave my house right now?" | "Out. Now." / "Get out of my house." | 愤怒场景不讲礼貌；中式"请问你能不能…"在英文愤怒场景里=讽刺而非真实请求 |
| "I was wondering if perhaps you might have some time later to talk about this situation." | "Free later? We need to talk." / "Five minutes. Now." | 省略 I was wondering if perhaps you might；约会/严肃对话一律直给 |

### 模式 4：中式比喻/文化梗 → 北美等效比喻（或直接删）
| ❌ 中式直译（文化错位） | ✅ 北美等效表达 | 理由 |
|---|---|---|
| "He is just a toad wanting to eat swan meat."（癞蛤蟆想吃天鹅肉） | "He's way out of her league." / "Dude, SHE is way out of YOUR league." | 直接说"配不上/差距大"，不用动物比喻；北美 audience 不吃中式动物比喻 |
| "She looks like a fox spirit / seductress."（狐狸精） | "Total man-eater." / "She eats men for breakfast." | 狐仙=超自然世界观专属；现实里说 "man-eater" / "black widow" |
| "He's just a turtle hiding in his shell."（缩头乌龟） | "Fucking coward." / "Pussy." / "The guy runs from everything." | 不用乌龟比喻；直接骂 coward 或 pussy（看角色粗话程度） |
| "The truth will come out of the water one day."（水落石出） | "The truth always comes out." / "It'll all come out. Eventually." | 删除中文成语意象，保留语义即可 |

### 模式 5：中式"情绪抽象词" → 可拍摄的动作化台词
| ❌ 小说式/不可拍（翻译腔重灾区） | ✅ 可拍摄 + 口语化 | 理由 |
|---|---|---|
| "Her eyes flashed with complicated emotions."（眼神闪过复杂情绪——完全不可拍） | *（改成动作+台词）* She freezes. Her fingers curl tight around the glass. Then she laughs — cold, sharp, nothing like the smile he knows. "Nice story. Now get out." | 主观判断词（眼神闪过情绪）= 编剧懒；改成观众能看见的动作（fingers curl, laughs cold）+ 台词 |
| "He felt a sharp pain in his heart when he saw her leave."（他心里一阵刺痛——不可拍） | *（改成动作+短台词）* He watches her walk away. Doesn't move. For five whole seconds. Then he slams his fist into the wall. "Dammit." | "心里痛"转成**肢体动作**（fist slams wall, doesn't move 5 秒）+ 脏话；观众自然懂 |
| "She was filled with anger and hatred toward him for what he did."（她心中充满愤怒与仇恨） | *（改成动作+对白）* She steps in close. Voice drops. Like she's saying a secret. "One day. You're gonna pay for every single thing." Then she turns and walks out. | 不说 "filled with hatred"；威胁的内容 + 声音大小变化（drops = 更吓人）= 可拍的愤怒 |

---

## 三、分题材场景对白样本（6 大题材 × 3 典型场景）

> **用法**：/episode 写对应题材场景时，直接套这里的**台词节奏模式 + 词汇选择**（不要复制内容本身，但腔调/断句/情绪节奏可以直接照搬）。每场景 6-8 句对白样本。

### 题材 1：超自然（狼人/Alpha）—— 拒绝/标记仪式 + 身份觉醒

**场景 A：当众拒绝（Ep2 标准爆点）**
```
**SHADOWPACK PACK HOUSE - NIGHT**
Pack gathered. All eyes on ELENA (20s, human-ragged jeans, shaking hands).

CROWD MURMURS die.

RYKER (30s, Alpha in every line of him) steps forward. Looks at her.

                    RYKER
          Don't. Don't come closer.

                    ELENA
          What… what are you —

                    RYKER
          (quiet, cuts her off)
          You're not my mate.

The crowd GASPS. Elena freezes.

                    ELENA
          (whispers)
          ...What?

                    RYKER
          I, Ryker Voss, Alpha of ShadowPack,
          reject the bond.

Some pack members FLINCH. Elena's hands start shaking so bad she drops her bag.

                    ELENA
          (voice cracks, then — clear, razor)
          Fine.

She looks him dead in the eye.

                    ELENA (CONT'D)
          Fine by me.

She turns and walks out. Doesn't look back.
                    Ryker's jaw tightens. He's still staring at the door, five full seconds after she's gone.
```

**场景 B：第一次感受到 Bond（物理反应 = 可拍）**
```
**DINER - DAY**
Elena's working. In walks Ryker — he said he'd never come near her again.

He stops the second he sees her. His pupils blow wide.

                    ELENA
          (without looking up from wiping a glass)
          You rejected me. Leave.

                    RYKER
          I can't.

He steps closer. She smells him — pine, rain, something raw. Her hands stop moving.

                    ELENA
          (sharp)
          What do you mean — you CAN'T?

                    RYKER
          (low, like he's admitting a wound)
          Every inch of me is screaming to get closer.
          Every bone in my body KNOWS you're mine,
          even if my stupid pride doesn't.

Elena finally looks at him. Her chest is rising fast.

                    ELENA
          Then why. Did you. REJECT me.

                    RYKER
          Because I'm scared.
                    (pause. He's never said that word out loud.)
          Of what'll happen to you. If you stay.
```

---

### 题材 2：霸总契约婚姻 / 五年归来带娃

**场景 A：契约签订（高张力）**
```
**KLEIN ENTERPRISES BOARDROOM - DAY**
SEBASTIAN KLEIN (30s, cold as the glass table) slides a contract across.

                    SEBASTIAN
          Sign.

                    AVA (20s, small-town, fierce)
          I said I'd think about it.

                    SEBASTIAN
          You don't get to think. You get to sign,
          or your mother loses the house by Friday.

Ava flinches. Stares at him.

                    AVA
          (quiet, tight)
          You're a monster, you know that.

                    SEBASTIAN
          (flat, zero reaction)
          Monster pays the mortgage. Sign.

She picks up the pen. Then stops.

                    AVA
          One clause.

                    SEBASTIAN
          (raises one eyebrow)
          Beggars don't negotiate.

                    AVA
          No sex. No touching. Not ever.
          This is a contract, not a marriage.

Sebastian stares at her for three long seconds.

                    SEBASTIAN
          (amused, for half a second)
          Deal.
```

**场景 B：五年后机场重逢 + 女儿先开口**
```
**AIRPORT ARRIVALS - DAY**
Ava walks through, head high, 4-year-old LILY on her hip.

Ava FREEZES.

There he is. Sebastian. Same tailored suit, same impossible jawline, five years older and somehow hotter.

He sees her. Then his eyes drop to Lily.

                    SEBASTIAN
          (quiet, sharp)
          ...Whose child is that.

                    LILY
          (tiny, loud, no filter)
          You look like my daddy. But my daddy's dead.

Ava's face goes white. Sebastian's eyes cut back to Ava.

                    SEBASTIAN
          (iceberg, every syllable a weapon)
          Dead. Am I.
```

---

### 题材 3：黑帮罗曼史（Mafia Romance）—— 第一次对峙 + 保护场景

**场景 A：大佬第一次见女主（她握有证据）**
```
**UNDERGROUND CASINO BACK ROOM - NIGHT**
VESPER (20s, poor, proud, scared but not showing it) is brought in. Two goons.

RAYMOND MORETTI (30s, Mafia king, eyes like a shark) sits at a desk. Doesn't stand.

                    RAYMOND
          You have something that belongs to me.

                    VESPER
          I have proof your cousin killed my brother.
          Sucks for him. Sucks for YOU.

The goons MOVE. Raymond lifts one hand. They freeze.

                    RAYMOND
          (to goons, low)
          Out.

Goons leave. Door clicks shut. Just them.

                    RAYMOND (CONT'D)
          Everyone who's ever blackmailed me
          is at the bottom of the river.

He stands. Walks around the desk. Stops inches from her.

                    RAYMOND (CONT'D)
          (whispers)
          Why aren't you scared.

                    VESPER
          (doesn't back up)
          Cuz I got nothing left to lose.
          You can kill me. Or we can both get what we want.

Raymond stares at her. Then — the smallest, coldest smile.

                    RAYMOND
          (quiet, already made up his mind)
          Interesting.
```

---

### 题材 4：女性复仇逆袭 —— 第一回合打脸

**场景：派对当众揭穿女配谎言**
```
**MANSION BALLROOM - NIGHT**
CROWD chattering. SOPHIA (villainess, in couture) is the center of attention.

ISABELLA (20s, the "dead" wife, back from the ashes) walks in.

Dead silence. Sophia's champagne flute FREEZES halfway to her lips.

                    ISABELLA
          (smile sweet, voice clear)
          Having fun with MY husband's money?
          While I was rotting in a foreign jail YOU put me in?

The crowd GASPS. Sophia recovers fast —

                    SOPHIA
          You're insane. Security — REMOVE her.

                    ISABELLA
          (holds up a USB drive)
          Funny thing. I found some emails.
          From YOU. To the "thieves" who "robbed" the house.
          Turns out the only thing you ever stole
          was four years of my life.

She plugs the USB into the giant screen. Emails pop up. Signed by SOPHIA.

                    ISABELLA (CONT'D)
          (to Sophia, quiet, ice-cold)
          Your turn to rot.
```

---

### 题材 5：Secret Baby 萌宝 —— 父女第一次单独相处

**场景：男主带娃去游乐园（意外破冰）**
```
**AMUSEMENT PARK - DAY**
KANE (billionaire, never held a kid) kneels. Stares at 4-year-old ZOE.

                    KANE
          So. You like… roller coasters?

                    ZOE
          (judgmental)
          You don't know how to talk to kids.
          My mommy talks to me like a REAL person.

Kane blinks. That's a first. No one talks to him like that.

                    KANE
          (awkward)
          Okay. Uh. Real person.
          What do you want to do, real person?

                    ZOE
          I want the big unicorn. The one with the sparkly horn.
          You can only get it by winning at ring toss.
          Nobody's ever won it for me.

Kane stands. Cracks his knuckles.

                    KANE
          Nobody yet.

Ten minutes later, Kane returns with the giant unicorn under one arm. Zoe's eyes are the size of plates.

                    ZOE
          (whispers)
          ...You're cool, Daddy.

Kane freezes. It's the first time anyone's ever called him that. He doesn't know what to say.
                    So he just — holds out the unicorn. She takes it. Hugs it. Hugs him too.
                    He doesn't hug back at first. Then, slowly, gently, he does.
```

---

### 题材 6：悬疑惊悚 —— 线索初现（女主发现不对劲）

**场景：雨夜收到匿名邮件**
```
**APARTMENT - NIGHT / STORM**
JESS (20s, journalist, disheveled) stares at her laptop.

Storm outside. Thunder RUMBLES.

Her inbox. New email. No sender. Subject: "HE WAS NOT THE FIRST."

She clicks.

                    JESS
          (whispers)
          ...What the fuck.

Attachments: three photos. Three different women. All dead. All with the same small tattoo behind the ear — the EXACT same tattoo as her missing sister.

She scrolls down. One line of text at the bottom of the email:

"YOU WILL BE NUMBER FOUR."

Her hands are shaking so bad she almost drops her coffee mug.

Then — her PHONE RINGS. Unknown number.

She stares at it. Three rings. Four.

She picks up.

                    JESS (CONT'D)
          (voice tight)
          Who is this.

SILENCE on the other end. Then — breathing. Slow, heavy, like the caller is smiling.

Then, one line. Whispered. Male.

                    CALLER (V.O.)
          You should have stopped looking.

DIAL TONE. She yanks the phone away. Stares at it. Then runs to lock every window in the apartment.
```

---

## 四、口语化改写快速自检清单（/episode 写完自查用）

> 每句对白过一遍，命中 3 条以上 ❌ 就需要改写。

| 检查项 | ❌ 不合格标志 | ✅ 合格标准 |
|---|---|---|
| 缩写率 | 完整形式 >30%（I am / do not / cannot 一堆） | 口语场景缩写率 ≥70%（I'm / don't / can't / gotta / wanna） |
| 句长 | 单句 >15 词连续出现 2 句以上 | 90% 的句子 ≤12 词，情绪爆发句 ≤6 词 |
| 主语完整 | 每句必有 I / You / He / She 开头 | ≥30% 句子省略主语（Been looking. / Not now. / Done?） |
| 情绪表达 | "I am very + 形容词"（I am very angry/sad/happy） | 用脏话/动作/事实对比替代（I'm so pissed. / 攥拳砸桌 / 对比信任与背叛） |
| 不可拍判断 | "眼神闪过" / "心中涌起" / "五味杂陈"等 | 改成具体动作（手指蜷缩/脚步停滞）+ 台词/表情 |
| 礼貌过度 | I would appreciate it if you could / I was wondering if perhaps | 直给（One more chance. / Free later?） |
| 中文比喻 | 癞蛤蟆/狐狸精/水落石出等文化梗 | 换北美等效（out of my league / man-eater / truth always comes out） |

---

*（语料随公开英语影视/短剧对白样本持续扩充。）*
