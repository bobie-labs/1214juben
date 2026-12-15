# 1214juben　剧本创作工作台

**让从没写过剧本的人，从一句灵感写到一部能跨季接着改的 AI 漫剧。** [本机工作台](docs/检查表.md#preview)可以新建、搜索、分季写作和找回旧稿。连接编剧后能聊灵感、写总结、连写时核对前文、按三种程度打磨一遍，在稿纸上核对前文并比较改稿。未连接也能手写。当前为开发预览，设备兑换和计量在同一台可信电脑上验证。正式安装、跨设备网关和长篇质量仍需分别验收。

已配置这台 Windows 电脑后，双击项目下的 **private → 漫剧工坊**。第一次点「新建作品」，填名字、选市场就可以聊。还没想好写什么，可以点「看市场」读本期榜单和平台简介，再点「从这个方向聊」。看榜不扣积分，你点发送后编剧才开始写。个人作品始终保存在「本机工坊 → 工坊资料 → 作品」。[首次准备、换版和找回入口](docs/检查表.md#workshop) 换到没有本机 `private` 的另一台电脑时，直接按下方开发入口里的「GitHub 源码包换机验收」操作。

## 从这里继续

[读唯一的产品需求 PRD](docs/PRD.md)　·　[按时间查用户原话和当时的答复](docs/依据/2026-12-14.md)

先看 [交付顺序](docs/总计划.md) 和 [GitHub 原票](https://github.com/bobie-labs/1214juben/issues)。遇到「选 B」「就按刚才的来」等指代，回到原话按编号核对上一条 AI 建议。产品选择以作者最近的明确决定为准。

[查看写作与改稿阶段的两页静态样张](docs/设计/工作台样张.pdf)。刚建作品时只有灵感对话。

《末班车》的作者把票号从 **17** 改成 **71**。她关掉软件，第二天说“接着写”。第 2 集应当用 **71**，第一集保留她亲手改的文字。她提出“让妹妹第一个报失”，看板要能在动笔前告诉她哪三处会变，采用后还能恢复。

写好后，在左侧点「导出剧本」，选一集、整季或全剧。阅读版在电脑上双击就能看，也能打印。要在其他编辑器里接着改，可以选纯文本。另存的副本不会影响原稿。

分集稿纸旁点「换个写法」，可以挑一个例子试写同一场戏。看例子免费，试写按实际用量计费。

每天研究的新写法也要经得起同样具体的追问。比如把“妹妹支持姐姐”改成“妹妹签字给姐姐作证，自己的早退记录也会曝光”。[看这条建议从哪里来、为什么可能有效、什么时候该弃用](docs/设计/写作知识.md)。

## 开发入口

[参与规则](AGENTS.md) · [目录地图](docs/设计/架构与目录.md) · [本地检查和托管 CI](docs/检查表.md)

### 已有 Git 检出与 CI

从仓库根运行。以下轻检只用 Git 与 Node.js 24，不需要模型密钥。跨进程测试另用 Rust 稳定工具链，窗口测试的浏览器、npm 缓存和临时资料只装在本次仓内 `target/preview-*` 目录。合成测试的临时账本和工作区由 [temp.mjs](ops/verify/temp.mjs) 建在仓内 `tmp/`，并显式传给子进程 `TEMP`、`TMP`、`TMPDIR`；指定目录或父目录被符号链接、Win32 junction 重定向时拒绝写入和清理。

```sh
git config --local core.hooksPath ops/hooks
node ops/verify/repository.mjs
node --import ./ops/verify/boundaries.mjs --test --test-concurrency=1 ops/verify/repository.test.mjs ops/verify/temp.test.mjs ops/verify/source.test.mjs "tests/contract/*.test.mjs"
```

第一条只在本仓启用已审过的提交和推送钩子。已有自定义钩子的检出先核职责，避免覆盖。无参数的 `node ops/verify/check.mjs` 保留原检出全检：G01/G02、同一批合成测试，按锁取依赖后离线测试 Rust 核心。它在仓内 `tmp/check-*` 新建本次运行目录并把子进程的 `TEMP`、`TMP`、`TMPDIR` 指向那里；Cargo 的 `CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR` 统一指向其中的 `cargo-target` 并清除继承的外部改向与 `CARGO_BUILD_TARGET`，只沿用 Windows 入口已建好的 `tmp/ci-*/out` 受控交付目标，并保留 `CARGO_HOME`、工具链和其他环境；结束或失败只回收本次目录。[Windows 工作任务](.github/workflows/windows.yml)通过 `ops/verify/windows.ps1` 使用独立工具链运行这套全检，再复验 Windows 文件、跨进程和窗口。托管 Ubuntu 任务先在同一检出核对提交与原票，运行 `node ops/verify/repository.mjs` 检查 G01/G02，再用 `git archive HEAD` 导出到仓内 `tmp` 的全新目录，在确认没有 `.git` 的导出目录运行 `node ops/verify/source.mjs`，由它完成合成测试、按锁测试/编译与空库核验，不在同一任务重复跑同一批编译测试。源码包验收不替代这些 Git 检查、托管 CI 或 Windows 独立验证。

### GitHub 源码包换机验收

解压 GitHub Release 或仓库源码 ZIP（没有 `.git`，也没有本机 `private`）后，在解压目录根使用现成的 Node.js 24、Rust/Cargo（版本下限见 `apps/desktop/src-tauri/Cargo.toml` 的 `rust-version`）和平台链接器（Windows 的 MSVC Build Tools 或 MinGW，macOS/Linux 的 `cc`/`clang`）。这里不下载或安装工具链，也不复制主目录的配置或作品；缺 Node、Cargo、符合版本的 rustc 或链接器时会直接失败并提示。源码包验收复用本机已装的工具链，不调用 [windows.ps1](ops/verify/windows.ps1) 再下载一套 Windows 工具链。

```sh
node ops/verify/source.mjs
```

这是**源码包验收**，不是 Git 检查：它不运行依赖 Git 索引的 G01/G02，也不读取 `private`、模型配置或已有作品。命令按顺序运行合成测试、`cargo fetch --locked`、`cargo test --offline --locked --jobs 1`，再按锁离线编译本平台 `studio-local`。本次构建工作区是仓内 `tmp/source-build-*` 新建的隔离目录，不复用旧程序；合成测试、Cargo 和空库核验的子进程显式使用其中的 `temp` 作 `TEMP`、`TMP`、`TMPDIR`，Cargo 的 `CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR` 统一指向其中的 `cargo-target` 并清除继承的外部改向与 `CARGO_BUILD_TARGET`。产物 SHA256、`Cargo.lock` 摘要和工具版本会打印并写入 `provenance.json`。成功后把程序、`provenance.json` 与 `workshop` 移入新的 `tmp/source-*` 交付目录，整个构建工作区回收，交付目录移出清理登记、不再可清理；任一步失败立即停止并只回收本次构建或交付目录，同处旧物保留。

通过后，它在仓内 `tmp/portable-*` 独立目录用现有 [portable.mjs](ops/verify/portable.mjs) 对刚编译的程序做空库核验，并创建一个全新的空作品目录 `tmp/source-*/workshop`，最后打印可直接运行的手写预览命令，形如（Windows 程序名带 `.exe`）：

```sh
node ops/verify/preview.mjs tmp/source-XXXXXX/studio-local.exe tmp/source-XXXXXX/workshop
```

这个小入口清除 `STUDIO_MODELS_FILE` 和 `STUDIO_CREDITS_DIR` 后调用现有 [预览服务](ops/preview/studio.mjs)。从解压目录根运行打印的命令，打开输出的 `http://127.0.0.1:<端口>` 即可手写，Ctrl+C 结束，不留常驻服务。预览只连接这个新建空目录，不读取模型、研究资料、积分或已有作品；保留该目录并再次运行同一命令可找回这次手写的稿件。

[本机作品验证](docs/检查表.md#offline)用独立进程和实际 Markdown 文件重放《末班车》。读到票号 71 后，恢复到 17 会新增一版，作者仍可再取回 71。测试只用合成作品。

模型连接只在[网关进程](docs/设计/架构与目录.md#providers)配置。默认测试不联网。真实线路核对有用量，不能在共享机上带入个人文件。

## 这次把什么分开了

| 作者关心的事 | 负责人 | 直接收益 |
|---|---|---|
| 我写到哪了 | 本机作品库 | 关掉对话，正文和历史仍在 |
| 这段怎么写 | 通过 AG-UI 接入的主 Agent | 自然语言和快捷动作共用一个工作台，Goal 可以持续完成长任务 |
| 今天学到什么 | 按市场更新的写法与独立政策资料 | 更新写法无需更新客户端。库暂时不可用仍能看稿改稿 |
| 修改是否生效 | 本机按版本保存后重新读取 | 显示“已保存”就能找回。模型完成与费用结算单独显示 |

## 要查哪件事

| 问题 | 到这里看 |
|---|---|
| 新项目明确要求了什么 | [本轮原话](docs/依据/2026-12-14.md) |
| 旧需求有哪些历史依据 | [60 段摘录与取舍](docs/依据/原话摘录.md) · [502 份需求记录和 154 份决策的来源清单](docs/依据/来源清单.csv) |
| 左边看板、右边对话，怎么操作 | [工作台交互](docs/设计/工作台.md) |
| 怎么判定写完、没丢、没重扣、没有串项目 | [行为规格与同版验收](spec/产品行为.md) |
| 每个模块放哪里，换掉一个会影响谁 | [架构与逐层目录](docs/设计/架构与目录.md) |
| PandaWiki 能否接入，四个写剧与小说项目有哪些可借鉴之处 | [开源研究与接入试验](docs/依据/开源研究.md) |
| 过去那些老问题怎么防 | [15 个旧问题与失败样本](docs/依据/旧问题与防复发.md) |
| 参与项目从哪开始，规则写在哪 | [AGENTS.md](AGENTS.md) · [项目协作](docs/项目协作.md) |
