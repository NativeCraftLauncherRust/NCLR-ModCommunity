# NCLR Mods 实施进度

更新日期 2026-12-02（Asia/Shanghai）

| 工作项 | 状态 | 证据与待核对项 |
| --- | --- | --- |
| 检查现有 GitHub 仓库 | 已完成（代码与本地测试） | NCLR 和 Registry 可读，账户在组织内具备管理权限。Registry 实际 `.hmod` 读取、WASM 静态验证和签名索引测试已执行。设备安装验收待独立 PR 检查。 |
| 核对域名和 Cloudflare | 生产站点可用 | `mods.nclr.cc.cd` 已绑定社区 Worker。生产部署 46885345345 和公开 smoke 测试通过。 |
| D1、暂存与 Turnstile | 生产配置已核对 | Worker 使用 D1、GitHub 私有暂存和 Turnstile。生产 D1 当前记录到 `0001`，部署流程会补齐 webhook 回执和首次投稿所需迁移。 |
| Registry 协议、索引和签名 | 已完成首发 | `main` 实现协议、Schema、包校验、撤销、确定性索引和受保护发布。GitHub Actions `Publish signed Registry` 运行 46767533219 成功，`index` revision 1 已用独立保存的公钥重新验签通过。 |
| React 站点、Worker 和数据库 | 已完成（本地） | React/Vite/Hono/Worker 源码位于独立子仓库，现有根站源代码未修改。生产 Worker 已部署。文件先行改动待交付分支合并和发布。 |
| 账户、投稿和管理员闭环 | 实现完成，生产未验收 | GitHub OAuth 和 App 的生产绑定已配置。组织安装权限包含 Contents 写入、Actions 写入、Pull requests 写入和 Administration 读取。Registry 已登记发布 App 的 Bot ID。部署后通过管理员接口核对实际暂存作用域，随后用真实投稿完成端到端验收。 |
| Registry 生产同步 | 已验证 revision 1 | 生产 D1 的 `last_error` 为空，公开状态为 operational。实际新版本从私有暂存到正式发布和签名同步仍待验收。 |
| NCLR 客户端功能与独立 PR | 已完成独立分支和 PR #14，设备未验收 | Rust 签名索引、撤销与安装 staging、iOS 原生桥接已提交：https://github.com/NativeCraftLauncherRust/NCLR/pull/14 。主仓现有工作区和开发分支未改写。公开 CI 未配置为必需检查，真机安装和动画未验证。 |
