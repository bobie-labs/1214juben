# Primitives

这里保存可独立升级、验证和回退的基础构件事实卡。每张卡只记录当前仓库实际接线与可核对的上游来源，不是运行时状态表，也不复制[项目协作](../项目协作.md)的规则。

按需加载：先读相关卡片，再形成本次接线研究包；没有成熟来源、公开接口契约或兼容性验证时，停在调查，不先手搓替代品。卡片字段必须覆盖：

`upstream`、`source`、`version`、`license_or_limitations`、`entrypoint/interface_contract`、`data_boundary`、`permission_boundary`、`dependency_direction`、`failure_propagation`、`upgrade_and_adaptation`、`rollback`、`risk_level`、`validation`、`legacy_exit`

最小骨架见 [`0000-template.yaml`](0000-template.yaml)，当前真实示例见 [`serde-json.yaml`](serde-json.yaml) 与 [`sha2.yaml`](sha2.yaml)。
