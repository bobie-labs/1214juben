# 1214juben　剧本创作工作台

**让从没写过剧本的人，从一句灵感写到一部能跨季接着改的 AI 漫剧。** [本机工作台](docs/检查表.md#preview)可以新建、搜索、分季写作和找回旧稿。连接编剧后能聊灵感、写总结、连写时核对前文、按三种程度打磨一遍，在稿纸上核对前文并比较改稿。未连接也能手写。当前为开发预览，设备兑换和计量在同一台可信电脑上验证。正式安装、跨设备网关和长篇质量仍需分别验收。

已配置这台 Windows 电脑后，双击项目下的 **private → 漫剧工坊**。第一次点「新建作品」，填名字、选市场就可以聊。还没想好写什么，可以点「看市场」读本期榜单和平台简介，再点「从这个方向聊」。看榜不扣积分，你点发送后编剧才开始写。个人作品始终保存在「本机工坊 → 工坊资料 → 作品」。[首次准备、换版和找回入口](docs/检查表.md#workshop) 换到没有本机 `private` 的另一台电脑时，直接按下方开发入口里的「GitHub 源码包换机验收」操作。

## 从这里继续

[读唯一的产品需求 PRD](docs/PRD.md)　·　[按时间查用户原话和当时的答复](docs/依据/2026-12-14.md)　·　[2026-12-17 文档归口](docs/依据/2026-12-17.md)

先看 [交付顺序](docs/总计划.md) 和 [GitHub 原票](https://github.com/bobie-labs/1214juben/issues)。遇到「选 B」「就按刚才的来」等指代，回到原话按编号核对上一条 AI 建议。产品选择以作者最近的明确决定为准。

[查看写作与改稿阶段的两页静态样张](docs/设计/工作台样张.pdf)。刚建作品时只有灵感对话。

《末班车》的作者把票号从 **17** 改成 **71**。她关掉软件，第二天说“接着写”。第 2 集应当用 **71**，第一集保留她亲手改的文字。她提出“让妹妹第一个报失”，看板要能在动笔前告诉她哪三处会变，采用后还能恢复。

写好后，在左侧点「导出剧本」，选一集、整季或全剧。阅读版在电脑上双击就能看，也能打印。要在其他编辑器里接着改，可以选纯文本。另存的副本不会影响原稿。

分集稿纸旁点「换个写法」，可以挑一个例子试写同一场戏。看例子免费，试写按实际用量计费。

每天研究的新写法也要经得起同样具体的追问。比如把“妹妹支持姐姐”改成“妹妹签字给姐姐作证，自己的早退记录也会曝光”。[看这条建议从哪里来、为什么可能有效、什么时候该弃用](docs/设计/写作知识.md)。

## 开发入口

[参与规则](AGENTS.md) · [目录地图](docs/设计/架构与目录.md) · [本地检查和共享 Runner CI](docs/检查表.md)

### 已有 Git 检出与 CI

从仓库根运行。以下轻检只用 Git 与 Node.js 24，不需要模型密钥。跨进程测试另用 Rust 稳定工具链，窗口测试的浏览器、npm 缓存和临时资料只装在本次仓内 `target/preview-<run>-<attempt>` 目录；窗口入口只接受本次 `GITHUB_RUN_ID`、`GITHUB_RUN_ATTEMPT` 对应的该目录，核对路径和父级重解析点后才加载依赖或写入。合成测试的临时账本和工作区由 [temp.mjs](ops/verify/temp.mjs) 建在仓内 `tmp/`，并显式传给子进程 `TEMP`、`TMP`、`TMPDIR`；独立长篇样本也经同一工具在仓内 `tmp/` 新建自己的临时目录。指定目录或父目录被符号链接、Win32 junction 重定向时拒绝写入和清理。

```sh
git config --local core.hooksPath ops/hooks
node ops/verify/repository.mjs
node --import ./ops/verify/boundaries.mjs --test --test-concurrency=1 ops/verify/repository.test.mjs ops/verify/temp.test.mjs ops/verify/source.test.mjs "tests/contract/*.test.mjs"
```

第一条只在本仓启用已审过的提交和推送钩子。已有自定义钩子的检出先核职责，避免覆盖。无参数的 `node ops/verify/check.mjs` 保留原检出全检：G01/G02、同一批合成测试，按锁取依赖后离线测试 Rust 核心，隔离目录与 Cargo 输出改向由 [temp.mjs](ops/verify/temp.mjs) 和检查脚本统一管理，结束只回收本次目录。本仓 CI 使用共享 Windows Runner 上唯一的 [check.yml](.github/workflows/check.yml)，共两种入口：普通 PR 由 `pull_request_target` 自动检查 PR 头提交，`workflow_dispatch` 仅保留手工验收和主线发布；受信执行器固定为 `main` 上的当前副本，本轮规则基线是工作流来源提交（`executor_sha`），待验候选是 PR 头提交（`candidate_commit`），两者分列记录；受验脚本只存在于受信执行器副本内，三段作业共用同一份，候选工作树无法自带或改写它。PR 入口只按 API 校验 PR base 仓库与分支、同仓来源、头提交及原票，PR 事件的 `GITHUB_REF` 不参与 base 判断；`main` 的 `protected=true`、保护 API HTTP 200、required checks `approve`、`check`、`windows`、`strict=true`、`enforce_admins=true` 由版本席在合入前作为外部平台门禁核验，受验脚本不读取保护 API，也不把普通 token 当作保护事实。产物只按候选提交号消费。本仓 CI 默认只验证，且不向 GitHub 上传任何 artifact，受信工程门不依赖上传；手写验收需要同版程序与截图时显式追加 `-f deliver=true`，此时产物只复制进自托管 Runner 持久证据目录并记录 SHA256、命令、结果、UTC 时间与保留期，取件条件和摘要核对见[检查表](docs/检查表.md#workshop)。派发前提、串行 `approve → check → windows`、检出前后复核和合并条件见[项目协作](docs/项目协作.md)；各段检查内容见[检查表](docs/检查表.md#shared-windows)。源码包验收不替代 Git 检查、共享 Runner CI 或 Windows 独立验证。

保护结构不是候选脚本的运行时权限探测：版本席在合入前外部核验 `main` 的保护状态、保护 API HTTP 200、required checks、strict 与 enforce_admins；受验脚本只使用普通 `github.token` 完成 PR、Issue、规则历史和仓库内容校验，不把它当作保护事实。若外部门禁不可读或不一致，恢复条件是先修复平台保护配置并由版本席重新读回，再启动受信验收。

### GitHub 源码包换机验收

解压 GitHub Release 或仓库源码 ZIP（没有 `.git`，也没有本机 `private`）后，在解压目录根使用现成的 Node.js 24、Rust/Cargo（版本下限见 `apps/desktop/src-tauri/Cargo.toml` 的 `rust-version`）和平台链接器（Windows 的 MSVC Build Tools 或 MinGW，macOS/Linux 的 `cc`/`clang`）。这里不下载或安装工具链，也不复制主目录的配置或作品；缺 Node、Cargo、符合版本的 rustc 或链接器时会直接失败并提示。源码包验收复用本机已装的工具链，不调用 [windows.ps1](ops/verify/windows.ps1) 再下载一套 Windows 工具链。

```sh
node ops/verify/source.mjs
```

这是**源码包验收**，不是 Git 检查：它不运行依赖 Git 索引的 G01/G02，也不读取 `private`、模型配置或已有作品。它先在仓内 `tmp/source-build-*` 新建隔离构建工作区，不复用旧程序；`cargo`/`rustc` 的 `--version` 探测与后续合成测试、`cargo fetch --locked`、`cargo test --offline --locked --jobs 1`、按锁离线编译本平台 `studio-local`、空库核验的子进程都在同一次受控目录内显式使用其中的 `temp` 作 `TEMP`、`TMP`、`TMPDIR`，Cargo 的 `CARGO_TARGET_DIR`、`CARGO_BUILD_TARGET_DIR`、`CARGO_BUILD_BUILD_DIR` 统一指向其中的 `cargo-target` 并清除继承的外部改向与 `CARGO_BUILD_TARGET`；缺工具保留缺少 `cargo`/`rustc` 的原始原因。产物 SHA256、`Cargo.lock` 摘要和工具版本会打印并写入 `provenance.json`。成功后把程序、`provenance.json` 与 `workshop` 移入新的 `tmp/source-*` 交付目录，整个构建工作区回收，交付目录移出清理登记、不再可清理；任一步（包括版本核对）失败立即停止并只回收本次构建或交付目录，同处旧物保留。

通过后，它在仓内 `tmp/portable-*` 独立目录用现有 [portable.mjs](ops/verify/portable.mjs) 对刚编译的程序做空库核验，再串行运行 [handoff-shelf.mjs](tests/journeys/handoff-shelf.mjs) 在同版真实 Rust 作品库上验证显式委派的 handoff 隔离、跨进程回报读回与地图页级锁（`stale_inputs`），并创建一个全新的空作品目录 `tmp/source-*/workshop`，最后打印可直接运行的手写预览命令，形如（Windows 程序名带 `.exe`）：

```sh
node ops/verify/preview.mjs tmp/source-XXXXXX/studio-local.exe tmp/source-XXXXXX/workshop
```

这个小入口清除 `STUDIO_MODELS_FILE` 和 `STUDIO_CREDITS_DIR` 后调用现有 [预览服务](ops/preview/studio.mjs)。从解压目录根运行打印的命令，打开输出的 `http://127.0.0.1:<端口>` 即可手写，Ctrl+C 结束，不留常驻服务。预览只连接这个新建空目录，不读取模型、研究资料、积分或已有作品；保留该目录并再次运行同一命令可找回这次手写的稿件。

### 受信任本机的独立网关预览

只在操作员掌管的同一台 Windows 电脑上验证。模型配置和账本只留在独立网关进程；工作台预览只接受可信命令行显式传入的回环地址和专用系统凭据目录。两个终端都从仓库根运行，先在终端一启动本轮 [开发网关](ops/preview/gateway.mjs)（`STUDIO_CREDITS_DIR` 与 `STUDIO_MODELS_FILE` 只设在这个进程）：

```powershell
$env:STUDIO_CREDITS_DIR = '<本轮网关专用账本目录>'
$env:STUDIO_MODELS_FILE = '<本机模型配置>'
node ops/preview/gateway.mjs
```

记下输出的 `http://127.0.0.1:<端口>`，再在终端二用本机已有的受验作品库程序和作品目录启动预览：

```powershell
node ops/preview/studio.mjs "<作品库程序>" "<作品目录>" --gateway "http://127.0.0.1:<端口>" --device "<专用系统凭据目录>"
```

`--gateway` 和 `--device` 必须同时由命令行显式给出，地址只接受原调用端认可的 `http://127.0.0.1:<端口>`，不接受环境变量预设地址；预览进程里若仍设有 `STUDIO_MODELS_FILE` 或 `STUDIO_CREDITS_DIR` 会拒绝启动。两种模式各把凭据与账本放在哪里、凭据目录独立性如何按真实路径校验与拒绝，见[架构与目录 · 凭据与积分](docs/设计/架构与目录.md#credentials)。预览进程不打开模型配置或账本：网关拒绝时只转达网关白名单业务提示，网关不可用时提示积分服务暂时无法响应，仍能手写、保存和取回本机作品，不显示零积分假象，也不自动退到别的模型；读不到的用量显示待核，不冒充零。手写源码入口、已有本机工坊快捷方式和自动化测试的合成供应方保持不变；真实供应商、跨机使用和正式分发另验。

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
| 2026-12-17 定了哪些文档规则与参考 | [本日原话与落点](docs/依据/2026-12-17.md) · [三套参考库](docs/参考/剧本方法三套/README.md) |
| 编剧研究怎么提假设、分级证据 | [编剧研究框架](docs/编剧研究框架.md) |
| 讨论前草案去哪了 | [归档草案](docs/归档/2026-12-14-讨论前草案.md) |
| 旧需求有哪些历史依据 | [60 段摘录与取舍](docs/依据/原话摘录.md) · [502 份需求记录和 154 份决策的来源清单](docs/依据/来源清单.csv) |
| 左边看板、右边对话，怎么操作 | [工作台交互](docs/设计/工作台.md) |
| 怎么判定写完、没丢、没重扣、没有串项目 | [行为规格与同版验收](spec/产品行为.md) |
| 每个模块放哪里，换掉一个会影响谁 | [架构与逐层目录](docs/设计/架构与目录.md) |
| PandaWiki 能否接入，四个写剧与小说项目有哪些可借鉴之处 | [开源研究与接入试验](docs/依据/开源研究.md) |
| 过去那些老问题怎么防 | [15 个旧问题与失败样本](docs/依据/旧问题与防复发.md) |
| 参与项目从哪开始，规则写在哪 | [AGENTS.md](AGENTS.md) · [项目协作](docs/项目协作.md) |
