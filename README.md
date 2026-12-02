# NCLR Mods

NCLR Mods V2 使用 Node.js 24、Hono、SQLite WAL 和本地文件存储，把现有 Astro 官网和独立 React 社区接入同一个本地入口。

```sh
npm ci
npm run dev
npm run admin:create -- local-admin
```

在另一终端交互执行管理员命令。使用 npm run build:all 构建官网与社区，使用 sh scripts/v2/prepare-registry.sh 准备固定版本扫描器。

- [社区首页](http://localhost:8080/mods/) · [创作者中心](http://localhost:8080/mods/dashboard/) · [管理后台](http://localhost:8080/mods/admin/)
- [官网](http://localhost:8080/) · [启动器下载](http://localhost:8080/download/)
- [开发文档](http://localhost:8080/docs/community/) · [OpenAPI](http://localhost:8080/docs/community/openapi.json)
- [进度](PROGRESS-V2.md) · [本地验收](docs/acceptance-v2.md) · [运行与运维](docs/operations-v2.md) · [App 集成](docs/app-v2.md)
- [旧版实施记录](PROGRESS.md) · [旧 Worker 运维](docs/operations.md)

执行 npm run typecheck、npm run lint、npm test、npm run build 验证代码。npm run test:e2e 使用独立数据库与存储。需要 Playwright Chromium、固定 Registry 扫描器及真实 .hmod。默认测试包来自相邻 NCLR 仓库的 fixtures/wasm-smoke/wasm_smoke.hmod，或用 NCLR_TEST_FIXTURE 指定。设置 NCLR_TEST_WEBKIT=1 增加 iPhone 与 iPad 的 WebKit 视口检查。
