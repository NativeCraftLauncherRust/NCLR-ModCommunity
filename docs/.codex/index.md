# NCLR Mods 社区代码导览

复核日期 2026-12-03

- [项目进度](../../PROGRESS-V2.md)
- [本地启动及运维](../operations-v2.md)
- [NCLR App 接入](../app-v2.md)
- 旧 Worker 源码在 worker/，迁移源 schema 在 migrations/。
- V2 Hono 应用在 server/，SQLite 迁移在 server/database/，任务执行器在 server/jobs/runner.ts。
- 社区前端在 apps/community/。官网复用相邻 Astro 构建结果，支持独立发布。
- 发布以私有暂存和现有 Registry 静态验证开始，人工审核后进入内容寻址文件库。下载由数据库判断，签名索引是公开批准状态的派生视图。
- 开发、迁移演练与浏览器测试使用不同 DATA_DIR。V1 与 V2 签名入口独立。原生客户端的主文件限制见 App 文档。
