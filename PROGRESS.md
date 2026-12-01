# NCLR Mods 实施进度

更新日期 2026-12-02（Asia/Shanghai）

| 工作项 | 状态 | 证据与待核对项 |
| --- | --- | --- |
| 检查现有 GitHub 仓库 | 已完成（代码与本地测试） | NCLR 和 Registry 可读，账户在组织内具备管理权限。Registry 实际 `.hmod` 读取、WASM 静态验证和签名索引测试已执行。设备安装验收待独立 PR 检查。 |
| 核对域名和 Cloudflare | 已调查 | `nclr.cc.cd` Active，Free Website。根域名由 `nclr-website` 提供，`mods.nclr.cc.cd` 当前无 DNS 或 Worker 域名绑定，账户 `workers.dev` 子域为 `kexinovo`。 |
| D1、R2 与 Turnstile | 进行中 | 初始无 D1 数据库，未发现 Turnstile Widget。R2 API 返回 10042，待账户在控制台启用 R2。 |
| Registry 协议、索引和签名 | 已完成首发 | `main` 实现协议、Schema、包校验、撤销、确定性索引和受保护发布。GitHub Actions `Publish signed Registry` 运行 46767533219 成功，`index` revision 1 已用独立保存的公钥重新验签通过。 |
| React 站点、Worker 和数据库 | 已完成（本地） | React/Vite/Hono/Worker 源码位于独立子仓库，现有根站源代码未修改。D1 迁移已实际应用到 `nclr-mod-community-db`。生产 Worker 尚未上传。 |
| 账户、投稿和管理员闭环 | 实现完成，生产未验收 | Git OAuth、用户数据库、投稿、审核、签名 PR 和撤销代码已实现；GitHub App 只安装到 4 个指定的仓库。生产 Worker 仍需 Cloudflare API Token，真实登录、发布与审核闭环未执行。 |
| Cloudflare 上线、生产验证 | 阻塞 | 域名可管理，R2 未启用且未被依赖。Cloudflare 连接器 OAuth 设备令牌允许读取资源和 D1 写入，但 Worker 上传和 Secrets 写入返回 403。需要一次性创建 Worker 部署 API Token，详见 `docs/operations.md`。`https://mods.nclr.cc.cd` 目前无法建立 TLS 连接。 |
| NCLR 客户端功能与独立 PR | 已完成独立分支和 PR #14，设备未验收 | Rust 签名索引、撤销与安装 staging、iOS 原生桥接已提交：https://github.com/NativeCraftLauncherRust/NCLR/pull/14 。主仓现有工作区和开发分支未改写。公开 CI 未配置为必需检查，真机安装和动画未验证。 |
