# 招聘内容抽取交接文档

更新时间：2026-12-30（LLM 单工作流阶段）  
当前抽取版本：`llm-v7`  
工作目录：`C:\Users\hyperion\Desktop\academic\工作-简历网站`

## 当前状态

- 解析阶段已改为 LLM 单工作流：选文 → 每篇文章一次模型调用（JSON 输出）→ 确定性校验归一化 → 按岗位逐行写库 → 静态多维表格展示。固定顺序执行，没有 agent 循环、工具调用、子代理或多模型协作。
- 默认模型直接使用当前 DSH 登录的 DeepSeek 账号（`deepseek-flash`，`https://api.deepseek.com/anthropic/v1/messages`，请求带 `x-dsh-auth-token`，默认关闭思考模式，`max_tokens` 默认 12000）。设置 `LLM_API_KEY`（或 `LLM_PROVIDER=openai`）可切换为 OpenAI 兼容 Chat Completions 接口。
- 最近一次真实运行（`llm-v7`）：250 篇非重复文章 → 28 篇 `ready`、193 篇 `needs_review`、29 篇 `not_recruitment`，失败 0。
- `recruitment_opportunities` 当前只有 `llm-v7` 的 1600 个岗位行，来自 221 篇公告：218 行 `ready`、1382 行 `needs_review`。`recruitment_extraction_jobs` 保留 `rules-v1` 至 `rules-v7` 与 `llm-v1` 至 `llm-v7` 的任务历史，旧版本任务状态为 `superseded`。
- `collection_articles` 250 篇非重复文章（总 287 篇）未改动。
- 展示页 `docs/recruitment-multidim-table.html` 已由 `npm run extract:render` 生成：1600 行、218 ready、221 篇公告；按岗位逐行展示来源、公告、单位、岗位、类型、行业、招聘时间、截止、地点、人数、学历、专业、届别、薪酬、申请方式、条件与证据、状态、复核原因、抽取版本和置信度。
- 抽取测试 28 项（`tests/extraction.test.js` 24 项 + `tests/extraction.e2e.test.js` 4 项）全部通过。其中 2 项数据库端到端测试需要 `DATABASE_URL` 并使用随机临时 schema，不写 `extract_demo`；不设置时 26 项通过、2 项跳过。
- 独立复核记录见[复核记录](recruitment-extraction-review.md)。`llm-v7` 最终复核仍发现 ready 中 6/218 行（2.75%）明确错误，全部在 `9d2e8b8b`（5 行“增城院区”岗位地点写成广州、1 行“中医儿科医生”与“针灸推拿医生”合并且人数不符），并列出若干需人工确认项。

## 流程与规则文档

- 工作流节点、提示词结构、校验规则、ready 门槛、配置项和测试说明见[招聘信息结构化抽取：单工作流（LLM）](recruitment-extraction.md)。
- 复核范围与各版本发现见[招聘解析结果独立复核记录](recruitment-extraction-review.md)。
- 展示快照见[招聘信息多维表格](recruitment-multidim-table.html)。

## 代码与命令

| 文件 | 作用 |
| --- | --- |
| `server/extraction/extract.js` | LLM 单工作流、提示词、校验、写库入口；`EXTRACTOR_VERSION = 'llm-v7'` |
| `server/extraction/schema.sql` | 解析表 DDL（与采集 schema 独立） |
| `server/extraction/render.js` | 只读展示渲染器 |
| `tests/extraction.test.js` | 24 项单元测试 |
| `tests/extraction.e2e.test.js` | 2 项数据库端到端测试 + 2 项纯渲染测试 |
| `docs/recruitment-extraction*.md` | 流程、交接与复核文档 |

在仓库根目录执行：

```powershell
$env:DATABASE_URL='postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo'
npm run extract:run
npm run extract:render
npm run test:extraction
```

- `extract:run` 输出摘要 JSON（`scanned`、`alreadyProcessed`、`processed`、`notRecruitment`、`opportunities`、`ready`、`needsReview`、`failed`）。有失败文章退出码 2；配置/缺少凭据/已有进程运行等致命错误退出码 1。
- `extract:render` 默认写 `docs/recruitment-multidim-table.html`，可用 `--output` 指定路径；连接串取 `RESULTS_DATABASE_URL` 或 `DATABASE_URL`。
- `extract:run` 只需要 `DATABASE_URL`；未设置 `LLM_API_KEY` 时走 DSH 账号模式，需要当前 DSH 已登录 DeepSeek。令牌从 `$DSH_HOME/.credentials.yaml`（默认 `~/.dsh/.credentials.yaml`）运行时读取，不写日志、不入库、不进 Git。

## 当前真实数据在哪里

临时 PostgreSQL 在 WSL Docker 容器 `campus-pg-demo`，容器停止后数据保留：

```powershell
wsl docker start campus-pg-demo
```

连接信息：

```text
postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo
```

查看结果分布（只读）：

```sql
SELECT extractor_version, status, count(*) FROM recruitment_opportunities GROUP BY 1,2 ORDER BY 1,2;
SELECT article_title, company_name, position_title, deadline_kind, deadline_date, locations, review_reasons
FROM recruitment_opportunities WHERE status = 'ready' ORDER BY deadline_date NULLS LAST;
```

解析表在临时演示库的 `extract_demo` schema，未迁移到正式库。不要把 `recruitment_opportunities` 当成正式库已有表，也不要把临时库当正式库。

## 模型与配置要点

- DSH 账号模式（默认）：`LLM_PROVIDER` 未设且无 `LLM_API_KEY` 时启用；`LLM_MODEL` 默认 `deepseek-flash`，`LLM_BASE_URL` 默认 `https://api.deepseek.com/anthropic`，请求路径 `/v1/messages`。
- OpenAI 兼容模式：`LLM_API_KEY` 非空或 `LLM_PROVIDER=openai` 时启用；`LLM_MODEL` 默认 `deepseek-chat`，`LLM_BASE_URL` 默认 `https://api.deepseek.com`，请求 `{LLM_BASE_URL}/chat/completions`，带 `response_format: json_object`、`temperature: 0`。
- 可调参数：`LLM_CONCURRENCY`（1–8，默认 1）、`LLM_TIMEOUT_MS`（默认 120000）、`LLM_MAX_TOKENS`（默认 12000）、`LLM_MIN_CONFIDENCE`（默认 0.6）、`LLM_MAX_BODY_CHARS`（默认 30000）、`LLM_THINKING`（DSH 模式默认 `disabled`）、`LLM_CLIENT_VERSION`（默认 `0.4.0-rc.1`）。
- 修改提示词、校验规则或模型后要提升 `EXTRACTOR_VERSION`，否则同文章、同哈希的已完成任务会被跳过。
- 同一数据库同时只允许一个抽取进程（PostgreSQL advisory lock `recruitment_extraction`）。

## 质量状态与已知问题

1. `llm-v7` 的 ready 仍有 6 行明确事实错误（2.75%），全部集中在 `9d2e8b8b`（广州医科大学附属妇女儿童医疗中心）：5 行“增城院区”岗位地点为广州，1 行“中医儿科医生”3 人应为“中医儿科医生 1 人；针灸推拿医生 2 人”。修正前不得把 ready 直接当作已核验职位发布。
2. 独立复核对 `needs_review` 抽样 15 行未发现应 ready；其中 2 行有地点过宽错误（不进入 ready）。`not_recruitment` 29 篇标题全部筛查、抽读 10 篇未发现误判。
3. 需人工确认/依据不足项：`18ac0f6c`（国企/文化传媒）、`f2ef2edb`（公司主体与地点混用）、`5164b038`（国企依据仅“子公司”）、`611d9418`（民企依据、学历为空）、`60824c47`（国企依据、岗位名）、`5ffa7ea0`（招聘主体口径）、`5d01660e`（党校行业归类）、`40eb0a26`（专业为空）、`dd5fdebc`（岗位名用专业方向）、`32423d4f`（岗位名统一为专任教师、人数不完整）等，详见复核记录。
4. 模型输出存在批间波动：同一提示词多次重跑时，长岗位表文章的地点/岗位拆分会出现时对时错。`llm-v7` 已通过程序守卫降低波动（地点守卫、截止文本依据、非固定截止措辞、多城市岗位地点复核、岗位名必填、公司制企业类型限制等），但没有完全消除。每个版本都要重新做独立复核。
5. 每篇文章只调用一次模型，当次失败记 `failed` 且不重试，下次重跑处理；调用超时/错误码会记录在任务表。
6. 入库正文是采集阶段 `.text()` 后的纯文本，表格结构已被压平；附件、图片、PDF、二维码中的岗位表没有解析，也没有重新抓取。
7. 结果页是静态 HTML 快照，不是在线服务；解析表在临时演示库。尚未接入正式职位表 `jobs`，也没有自动发布。
8. 采集层标题近似去重阈值（bigram 0.9）可能漏掉相似度较低的重复公告；抽取阶段不做跨文章去重。

## 不要做的事

- 不要在解析阶段重新抓取网站，不要修改采集连接器、采集配置、采集 schema。
- 不要把解析表 DDL 写回 `server/collection/schema.sql`。
- 不要用 `git clean`、`git reset --hard` 清理工作区；仓库里有历史临时数据，先确认再操作。
- 不要把临时演示库当成正式库，不要在正式库上直接执行未确认的 DDL。
- 不要把 `needs_review` 的字段直接投到前端，或把 ready 当作已人工核验的职位发布。
- 不要把 DSH 账号令牌或任何 API 密钥写入文档、日志、数据库或 Git。

## 工作区状态

- 当前工作区已提交到本地 Git（`main` 分支；采集/抽取代码、测试、配置、部署和文档均已提交，`.env`、`node_modules`、`.dsh-tmp` 被 `.gitignore` 忽略）。
- 远端仓库：`https://github.com/sxdeng-hepyrion/campus-job-tracker`（`origin`，`main` 已推送）。
- 任务临时文件 `.dsh-tmp/extraction-review` 和会话恢复转储 `.dsh-tmp/recovery` 已清理；`.dsh-tmp` 下其他历史目录是早期采集/公众号任务的中间数据，被 Git 忽略。
- 临时数据库容器 `campus-pg-demo` 可启动；当前 `recruitment_opportunities` 为 `llm-v7` 的 1600 行。
- 旧规则抽取 `rules-v1` 至 `rules-v7` 的代码已移除；其历史记录保留在任务表和 Git 历史中（提交 `6b75eeb` 及更早记录）。
