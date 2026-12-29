# 1214juben · 开工入口

目标是让新手从一句灵感写到一部可续写、可改稿的长篇 AI 漫剧；稳定分支为 `main`。

## 原件入口
- 产品需求：[PRD](docs/PRD.md)；行为：[产品行为 Spec](spec/产品行为.md)。
- 结构：[架构与目录](docs/设计/架构与目录.md)；计划：[总计划](docs/总计划.md)。
- 协作、反手搓与交付：[项目协作](docs/项目协作.md)。
- 构件事实卡：[docs/primitives/README.md](docs/primitives/README.md)；架构决策：[docs/adr/0000-template.md](docs/adr/0000-template.md)。
- 本次证据按 [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md)；方案追根按 `kill-sb-spec` 技能。
- 检查入口：[检查表](docs/检查表.md)；轻量验证：`node ops/verify/repository.mjs`。

## 关键门禁
- 先核 `origin/main`、基线、分支、工作树和未知改动；未知对象先保全，不直接删除。
- 先找成熟来源与公开契约，再决定适配；来源、接口或高危边界不明就停并回报。
- 只改当前任务允许的文件；不改业务、网关、状态库、正式作品库、模型、计费或 workflow。
- 每项改动走一个 Issue、一个 PR；固定 head 验证、独立审查、合入后回读与清场按[项目协作](docs/项目协作.md)执行。
- 作品只从本机作品模块保存；不得用固定正文、吞错或空结果冒充成功。
