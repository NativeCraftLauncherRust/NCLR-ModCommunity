# NCLR Mods 实施进度

更新日期 2026-12-02（Asia/Shanghai）

| 工作项 | 状态 | 证据与待核对项 |
| --- | --- | --- |
| 检查现有 GitHub 仓库 | 进行中 | NCLR 和 Registry 可读，已确认当前账户在两个仓库均为管理员。独立源码检出与 .hmod 验证在进行中。 |
| 核对域名和 Cloudflare | 已调查 | `nclr.cc.cd` Active，Free Website。根域名由 `nclr-website` 提供，`mods.nclr.cc.cd` 当前无 DNS 或 Worker 域名绑定，账户 `workers.dev` 子域为 `kexinovo`。 |
| D1、R2 与 Turnstile | 进行中 | 初始无 D1 数据库，未发现 Turnstile Widget。R2 API 返回 10042，待账户在控制台启用 R2。 |
| Registry 协议、索引和签名 | 进行中 | 在 Registry 独立工作区实现。发布所需信任根需单独配置。 |
| React 站点、Worker 和数据库 | 进行中 | 社区源码放在独立子仓库，现有根站源代码未改动。 |
| 账户、投稿和管理员闭环 | 进行中 | 待接通生产 OAuth、GitHub App、存储和明确授权的超级管理员。 |
| Cloudflare 上线、生产验证 | 待执行 | 以实际 HTTP、证书、数据库及业务结果更新。 |
| NCLR 客户端功能与独立 PR | 进行中 | 独立克隆，主仓现有工作区及开发分支保留。 |
