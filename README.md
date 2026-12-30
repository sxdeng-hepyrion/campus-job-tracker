# 校招求职网站

在校招机会页筛选职位并打开招聘原站。实际投递后，可登录记录进度，或手动添加从其他渠道投递的岗位。进度随账号保存，网页桌宠根据已记录的事件提供可关闭的反馈。

「我的进度」展示各阶段的记录数及比例，点选阶段可筛选。打开单条记录查看实际投递日期、当前阶段和历次变更的时间线。网页桌宠「小团」支持点开问候，登录后会根据已保存的投递进度显示留言。可在「设置」调整开启、静音或隐藏。

「求职时间线」按北京时间日期从左到右汇总所有岗位。可以为已有投递添加日期动作（例如 11 月 19 日参加面试），也可以补记自定义状态（例如等待 HR 回复）。动作和自定义状态都可以从时间线移除；投递的标准阶段仍在详情中更新。升级已有数据库时先再次执行 `npm run db:migrate`。

每个标准阶段都可填写过去、当日或未来的「状态日期」。横向时间线默认按每条投递最新状态的实际日期定位，未来安排单独显示。自定义状态以最新一次记录为准，可以勾选查看全部自定义状态。完整阶段历史保留在详情中。旧记录缺少实际日期时，迁移从历史阶段事件回填，之后可以手动校正。

投递详情现在分别提供「新增进展」和「编辑基础资料」。时间线中的每条后续进展可纠错或经确认移除。纠错保留原事件和历史条数；移除后按剩余记录重新计算当前状态。日期较早的补录会进入历史，当前状态由最晚日期决定，同日以记录顺序决定。投递起点统一在基础资料里修改。切换编辑时可保留草稿，遇到并发冲突时需要确认重新加载。自定义附注与标准当前状态同时显示。详细规则和验收场景见[状态维护约定](openspec/changes/campus-job-tracker/status-editing.md)。

日期显示在时间横轴下方，初始定位今天，也可通过「回到今天」重新定位。同日卡片按 Offer、面试、笔试或测评、已投递、自定义状态、其他安排、未通过、已撤回排序。标准状态使用独立主色，同组卡片用同色浅深区分，未通过和已撤回使用灰色。自定义名称和动作按名称中的面试、笔试、Offer 等关键词归组，其余保留为自定义状态或安排。

时间横轴位于状态卡片下方。笔试或测评、面试可填写轮次，并分别记录每轮日期。打开一条投递可查看该职位独立的横向进度时间线，包含实际投递及已记录的各轮笔试、面试、Offer 等事件。补录时从已有阶段开始，系统保留明确填写的历史。

## 本地启动

需要 Node.js 22.12 或更高版本、npm 和可连接的 PostgreSQL 实例。先创建独立的开发数据库和可在该数据库中创建表的登录角色。可在 PostgreSQL 管理工具里执行以下示例。示例密码只用于本地开发。

```sql
CREATE ROLE campus LOGIN PASSWORD 'campus_local';
CREATE DATABASE campus OWNER campus;
```

将 `.env.example` 复制为 `.env`，按实际数据库修改 `DATABASE_URL`，然后执行：

```sh
npm ci
npm run db:migrate
npm run db:seed
npm run dev:api
```

在另一个终端运行 `npm run dev`，打开终端显示的 Vite 地址，默认是 `http://localhost:5173`。如果更改前端地址，更新 `APP_ORIGIN`，开发 API 端口通过 `PORT` 配置，前端开发代理与其保持一致。

构建和启动单进程版本时，用 `npm run build` 和 `npm start`，浏览器直接访问服务端端口。将 `APP_ORIGIN` 设为用户实际访问的完整源，例如本地预览使用 `http://localhost:3000`。正式 HTTPS 环境设置 `NODE_ENV=production`，将 `APP_ORIGIN` 设置为实际 HTTPS 源。

## 职位导入和数据库运维

已增加独立的多来源信息归集服务，支持公众号、网页、RSS和名单外搜索发现，并可按地区与行业定向检索、按发布日期判断时效、跨来源去重。通用采集层的来源注册表、增量和健康度见[通用校招信息采集方案](docs/collection-general.md)，来源、时效、去重和定向检索的完整方案见[校招信息归集方案](docs/collection-scheme.md)，运行步骤见[自动归集说明](docs/collection.md)，本次 WeRSS 部署与阻塞点见[部署进度](docs/collection-progress.md)，测试结果见[采集验收记录](docs/collection-validation.md)。此阶段保存候选文章，不直接发布未经核验的职位。

公众号采集方法已冻结：2026-12-14 起不再探索 WeRSS、扫码授权或公众号检索查询，`config/collection.json` 中的公众号来源保持 `enabled:false` 并标记 `frozen:true`，历史代码与部署记录保留。当前新增 `campus` 来源，以声明式模板描述各校公开接口，由通用执行器下载公告和招聘资讯；文章与完整正文只写入 PostgreSQL 的 `collection_articles`、`collection_evidence`，不生成 JSON/CSV 结果文件。模板、字段、增量、限制和定期运行方式见[高校就业网采集](docs/campus-collection.md)。

结构化解析流程见[招聘信息结构化抽取：单工作流（LLM）](docs/recruitment-extraction.md)：固定顺序的单工作流 LLM 抽取，每篇文章一次模型调用（默认使用当前 DSH 登录的 DeepSeek 账号模型 `deepseek-flash`；也可以在 `.env` 配置 `LLM_API_KEY` 切换到 OpenAI 兼容接口），程序校验后按岗位逐行写入 PostgreSQL 宽表 `recruitment_opportunities`，不使用多代理或 agent 循环。解析步骤独立于采集：宽表与任务表位于 `server/extraction/schema.sql`，运行 `npm run extract:run` 只读取已经抓取的文章，不触发抓取；`npm run extract:render` 从解析表生成只读多维表格快照 `docs/recruitment-multidim-table.html`。当前结果（2026-12-30，`llm-v7`）：250 篇非重复文章得到 221 篇公告的 1600 个岗位行（218 行 ready、1382 行 needs_review），独立复核和已知残余问题见[复核记录](docs/recruitment-extraction-review.md)；抽取测试 `npm run test:extraction` 共 28 项。采集 schema 和采集流程未改动。

运行高校采集：`npm run collect:campus`。它只执行配置中的 `campus` 来源，按 `freshnessDays`（当前 30 天）过滤；每页候选 URL 批量查数据库，已入库文章在详情请求前跳过，并利用列表顺序在命中后确认后续 3 个候选也已入库时停止继续翻页，只下载新文章，同时沿用 URL/正文去重、来源健康和失败退避。常驻 worker 与 `collect:run` 也会自动执行已启用的高校来源。当前模板覆盖复旦、上海交大、浙大、南大和中国人民大学。查看数据库中的正文用 `npm run collect:articles -- --content --source campus:fudan --days 30 --limit 10`。每日定时可通过 Windows 任务计划脚本 `deploy/collection/register-campus-task.ps1` 注册，或直接使用已有的 `collect:worker`。

高校采集的模拟响应与模板测试用 `npm run test:collection`，数据库增量集成测试用 `npm run test:campus:integration`（需要独立测试库）；真实网络测试用独立测试库运行 `npm run test:campus:live`，只校验临时 schema 中的数据库内容并打印摘要，结束后删除 schema。

执行 `npm run db:seed` 可导入或更新 1,208 条演示职位，覆盖多行业、城市、届别和招聘状态，界面均标记为「演示」。演示日期相对运行日生成，重复执行会保留已有岗位 ID 和投递关联。真实职位通过 `npm run db:import -- <文件路径>` 导入，批次校验失败会报告原因并回滚。

导入文件为 UTF-8 JSON 数组。每条包含 `sourceSystem`、`sourceId`、`company`、`title`、`cities`（至少一个城市）、`industry`、`cohort`、`sourceName` 及 HTTP(S) `sourceUrl`。可选 `description` 提供最多 2,000 字符的职位说明。可选 `startsAt` 和 `deadline` 接收 YYYY-MM-DD 或带时区的 ISO 8601 时间戳。长期开放用 `longOpen: true` 且省略截止时间。

在升级前对目标库做备份。以下命令的连接串均替换为自己的库，恢复请选用单独的新建空库，验证成功后再切换应用连接。

```sh
pg_dump --format=custom --file=campus.dump "postgresql://USER@HOST/DB"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="postgresql://USER@HOST/RESTORE_DB" campus.dump
```

个人记录包含用户信息，备份文件与数据库连接配置应分别保存在受控位置。正式上线前需要确定真实职位源、邮箱验证和找回密码流程。

## 验收

使用独立测试数据库执行[联调验收脚本](openspec/changes/campus-job-tracker/acceptance.md)，其操作覆盖职位、用户会话、投递事务、桌宠和响应式布局。产品设计、接口字段和交付要求由[实施入口](AGENTS.md)链接。

将 `TEST_DATABASE_URL` 指向单独的测试库后运行 `npm run test:integration`。测试会创建带随机名称的隔离 schema、运行迁移和真实 HTTP 请求，并在结束时移除该 schema。测试角色需拥有该库的 schema 创建权限。

浏览器验收需要先启动载入演示数据的测试应用。运行 `npx playwright install chromium` 安装测试浏览器，也可以通过 `CHROME_PATH` 指向已有 Chrome。随后运行 `npm run test:browser`。应用地址默认是 `http://127.0.0.1:3000`，通过 `REVIEW_ORIGIN` 覆盖。脚本会创建一个测试账号，并将截图写入 `test-results/browser`。独立审核的结论和截图见[验收记录](docs/acceptance/README.md)。

## API 示例

向 `GET /api/v1/jobs?cities=上海&cities=北京&sort=deadline` 发送请求，响应包含当前页 `items`、筛选后的 `total`、全量开放数 `openCount` 和筛选候选 `facets`。向 `POST /api/v1/applications` 发送 `{"jobId":"从职位响应取得的 ID","appliedOn":"2026-11-15"}`，携带登录会话 Cookie、与应用匹配的 Origin、JSON 内容类型和本次提交的 Idempotency-Key。成功创建返回 201，响应含 `application`（新记录，初始 `stage` 为 `applied`，`version` 为 1）及可空的 `care`。其他路由与字段见[设计与接口约定](openspec/changes/campus-job-tracker/design.md)。
