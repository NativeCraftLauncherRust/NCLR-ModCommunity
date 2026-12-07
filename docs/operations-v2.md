# NCLR Mods V2 运维

## 本地开发

1. 使用 Node.js 24 LTS，至少 24.19。执行 npm ci。
2. 准备相邻官网的 Astro dist/，或运行 npm run build:all。WEBSITE_DIR 和 WEBSITE_DIST 可指定其他检出和构建路径。官网与社区可以独立构建。官网的 /docs/ 优先，新增技术文档位于 /docs/community/，英文 /en/mods/ 保留官网内容。
3. 复用相邻的 Registry 扫描器。运行 sh scripts/v2/prepare-registry.sh 路径可准备已固定源码及依赖版本的扫描器。需要 Python 3.11 和支持 Rust 2024 edition 的稳定工具链。REGISTRY_SOURCE、PYTHON 和 REGISTRY_VALIDATOR 可覆盖路径。当前采用 Registry 的 Horizon 0.2 WASM 发行包检查规则。
4. 可从 .env.v2.example 创建 .env。运行 npm run dev 启动社区 API 和后台执行器。浏览器访问 http://localhost:8080/mods/。
5. 在另一终端运行 npm run admin:create -- 新用户名。交互输入密码并保存一次展示的恢复码。

本地数据默认使用 .v2-local/。Playwright 使用独立临时目录和端口。用 NCLR_TEST_FIXTURE 指定实际 .hmod，用 NCLR_TEST_WEBKIT=1 增加 iPhone 和 iPad 的 WebKit 视口。没有真实 GitHub、邮件或 Turnstile 设置时，相应能力由配置声明。

## 迁移演练

使用 D1_ACCOUNT_ID、D1_DATABASE_ID 和 D1_READ_TOKEN 运行 node scripts/v2/export-d1.ts，输出一个受保护的 JSON 文件。源有发布包时，从经验证的旧签名索引下载制品，复核 SHA-256 后放入 D1_OBJECT_DIR，以哈希命名。运行 DATA_DIR=/private/isolated npm run migrate:d1 -- /private/d1-export.json。导入要求新的空数据库。迁移保留内部用户 ID、GitHub 身份、项目所有权和已公开版本。旧会话在迁移边界过期。旧审核记录、待处理投稿、媒体来源及同步记录保留在迁移存档表，旧待处理投稿需要重新接续审核。验证计数、外键、所有权及文件引用。最终迁移前暂停旧系统写入并重复全量迁移。生产导出及备份应加密存放。

旧客户端继续读取已配置的 V1 索引，V2 接入见[客户端文档](app-v2.md)。

## 未来部署

部署前重新核验备案、服务商接入、域名过白、HTTPS、社区及 App 运营条件、真实运营主体与投诉渠道。在受控入口验收。生产环境注册、评论、动态和反馈分别默认关闭。

当前目标主机已于 2026-12-03 从宁波 110.42.51.36（约 30GB 磁盘）更换为香港 154.37.214.75（97GB 磁盘，约 91GB 可用）。新主机尚未安装 Node.js、Docker 或 Certbot，也没有 NCLR 业务站点；上线前需按新磁盘和实际带宽重新评估存储配额、备份保留和连接限制，不沿用旧机 23GB 可用空间的假设。

- 重新核验现存服务、宝塔 Nginx 配置树、端口、资源及更新状态。用独立服务账户 nclr 和下载组 nclr-files。Nginx 用户仅获得对象目录的穿越权限及已批准文件的组读取权限。按实际 UID/GID 配置 OBJECTS_GROUP_GID。通过 POSIX ACL 允许 Nginx 穿越 /opt/nclr/data 和 /opt/nclr/data/storage，保留数据库及暂存权限。
- /opt/nclr/releases/<commit>/ 下分别放 community/ 与 website/，将业务数据保存在 /opt/nclr/data/。配置及密钥放 /opt/nclr/private/。配置文件仅受控账户可读。应用使用 /opt/nclr/current 下的版本化代码。
- 在 Linux 构建锁定依赖，准备固定的 Registry 扫描器。生产环境设置 NODE_ENV=production、PUBLIC_ORIGIN=https://nclauncher.top、PORT、DATA_DIR、WEBSITE_DIST、REGISTRY_SIGNING_KEY_FILE、NGINX_TRANSFER_LOG、运营主体和联系入口。Ed25519 私钥采用 PKCS#8，并限制为 0600。
- 替换 ops/nginx/community.conf.template 中的 NCLR_DOMAIN、NCLR_CERT_CHAIN、NCLR_CERT_KEY 与 NCLR_PORT。备份现有配置，先 nginx -t 再重载。内部路径仅映射已批准的对象。模板以 16 个并发连接、每条最多 172 KiB/s 预留 API 带宽。统计从完整响应完成日志批量入库。对 Nginx Range、HEAD、ETag、超时、反向代理及正式服务器资源重新验收。
- ops/systemd/ 包含 API、任务执行器和定时备份模板。使用 ops/deploy.sh 切换已构建的发布目录，使用 ops/rollback.sh 回滚代码。发布前为 SQLite 生成可恢复快照。结构性迁移必须考虑旧代码兼容。主机未部署前，部署脚本和 Nginx 模板处于待 Linux 验证状态。
- 使用 journalctl 跟踪 API 和执行器，ops/logrotate.conf 提供下载日志轮转。保留安全磁盘余量，定期检查未完成任务、加密备份状态和可用空间。

## 备份与恢复

备份使用 SQLite Backup API。在 AES-256-GCM 加密仓储中保存一致数据库、项目文件、媒体、待审核文件、索引、签名密钥及可选环境文件。内容按 SHA-256 增量复用，清单独立认证。以已有受控异地存储为生产备份目的地。备份密钥独立保存在访问受限的位置。

```sh
npm run backup -- keygen /private/secure/nclr-backup.key
BACKUP_KEY_FILE=/private/secure/nclr-backup.key npm run backup -- create /path/to/offsite
BACKUP_KEY_FILE=/private/secure/nclr-backup.key npm run backup -- restore /path/to/offsite/snapshots/DATE.enc /path/to/restored-data
```

默认保留 7 份备份。BACKUP_CONFIG_FILE 可添加备份环境文件。恢复到全新路径，核验全部文件哈希、数据库和外键，并让会话重新认证。恢复的签名密钥位于 private/registry.pem。恢复生产服务之前补齐在备份之后已经对外发布的撤销情况及最高签名 revision，再开放流量。检查挂载状态和最后验证时间，防止已失效的定时任务长期跳过备份。

下一次获授权部署后再更新全局 nclr-server Skill 的部署状态，并记录监听、提交、回滚、备份恢复证据。

### 生成发布包

运行 npm run build:all，再运行 npm run package:release -- 目标目录。发布包包括官网和社区 Web 构建、Node 服务及数据库迁移、运维模板和锁定依赖。未来在目标 Linux 架构上进入包内的 community/ 执行 npm ci --omit=dev，单独准备 Registry 扫描器。将打包好的文件用于部署脚本。发布包不包含数据库、环境密钥或本地用户测试数据。
