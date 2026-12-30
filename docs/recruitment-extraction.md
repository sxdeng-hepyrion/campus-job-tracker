# 招聘信息结构化抽取：单工作流（LLM）

状态：已实现 `llm-v7` 工作流。每篇文章调用一次 LLM 完成结构化抽取（默认使用当前 DSH 登录的 DeepSeek 账号模型 `deepseek-flash`，也支持 OpenAI 兼容接口），其余节点是确定性程序校验与写库。工作流内没有 agent 循环、工具调用、子代理或多模型协作。

最近一次真实运行（2026-12-30，`llm-v7`）：250 篇非重复文章 → 28 篇 `ready`、193 篇 `needs_review`、29 篇 `not_recruitment`，失败 0；`recruitment_opportunities` 共 1600 个岗位行（221 篇公告），其中 218 行 `ready`、1382 行 `needs_review`；展示页 [recruitment-multidim-table.html](recruitment-multidim-table.html) 同步为 1600 行、218 ready。

## 工作流

```
collection_articles（duplicate_of IS NULL）
        |
        v
节点1 选文：该 extractor_version 下已有 ready/needs_review/not_recruitment 任务的文章跳过；
        failed / running / 未处理文章进入待办；duplicate_of 非空的文章不进入结果
        |
        v
节点2 模型抽取：单次模型调用（默认 DSH 账号 Messages 接口，关闭思考模式），
        输入标题、发布日期、链接、正文；输出一个 JSON 对象：是否招聘 + 单位/类型/行业/
        截止/地点/岗位数组/学历/届别/人数/申请方式/证据/置信度
        |
        v
节点3 校验归一化：程序检查枚举、日期时间、岗位数组、置信度，计算 ready 门槛和 review_reasons
        |
        v
节点4 写库：每篇文章一个事务；按岗位逐行写 recruitment_opportunities；写任务状态
        |
        v
展示：npm run extract:render 读取解析表生成只读多维表格 HTML
```

代码：[server/extraction/extract.js](../server/extraction/extract.js)（工作流与校验）、[server/extraction/render.js](../server/extraction/render.js)（展示）、[server/extraction/schema.sql](../server/extraction/schema.sql)（表结构）。解析阶段只读 `collection_articles` 与 `collection_evidence`，不抓取网页、不解析附件、不调用采集连接器。

## 模型提供方

### 默认：当前 DSH 登录的 DeepSeek 账号（无需额外 API Key）

- 未设置 `LLM_API_KEY` 且未指定 `LLM_PROVIDER` 时，`modelConfig()` 选择 `dsh-account` 模式。
- 运行 `npm run extract:run` 时从 `$DSH_HOME/.credentials.yaml`（默认 `~/.dsh/.credentials.yaml`）读取 `deepseek-account-platform/default` 的账号令牌，只保存在内存，不写日志、不写数据库。
- 请求 `POST https://api.deepseek.com/anthropic/v1/messages`，请求头包含 `x-dsh-auth-token`、`anthropic-version: 2023-06-01`、`x-client-platform: web`、`x-client-version`；模型默认 `deepseek-flash`。
- 请求体默认带 `thinking: {type: 'disabled'}`（可用 `LLM_THINKING=enabled` 关闭该设置）。开启思考时会占用输出预算，长文章曾出现 `stop_reason=max_tokens`，因此默认关闭；`max_tokens` 默认 12000。
- 首次使用前需在当前 DSH 中登录 DeepSeek 账号；令牌不在项目内保存。
- 可用 `LLM_DSH_TOKEN` 直接提供令牌，或 `LLM_DSH_CREDENTIALS_FILE` 指定凭据文件路径。

### 备选：OpenAI 兼容 Chat Completions 接口

- 设置 `LLM_API_KEY`（或在 `.env` 中写入）即进入 `openai` 模式；也可显式设置 `LLM_PROVIDER=openai`。
- 默认 `LLM_BASE_URL=https://api.deepseek.com`、`LLM_MODEL=deepseek-chat`；可改成其他兼容供应商。
- 请求 `POST {LLM_BASE_URL}/chat/completions`，带 `response_format: {type: 'json_object'}`、`temperature: 0`。

### 通用配置

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `LLM_PROVIDER` | 有 `LLM_API_KEY` 时为 `openai`，否则 `dsh-account` | 提供方 |
| `LLM_MODEL` | 按提供方取 `deepseek-chat` 或 `deepseek-flash` | 模型名 |
| `LLM_BASE_URL` | 按提供方取 `https://api.deepseek.com/anthropic` 或 `https://api.deepseek.com` | 接口根地址 |
| `LLM_MAX_TOKENS` | `12000` | 单次输出上限 |
| `LLM_TIMEOUT_MS` | `120000` | 单次请求超时 |
| `LLM_CONCURRENCY` | `1`（1 到 8） | 并发处理文章数 |
| `LLM_MIN_CONFIDENCE` | `0.6` | 低于该值进入复核 |
| `LLM_MAX_BODY_CHARS` | `30000` | 单篇正文上限（当前最长正文约 1.1 万字符） |
| `LLM_THINKING` | `disabled` | 仅 DSH 模式；`enabled` 时不发送关闭参数 |
| `LLM_CLIENT_VERSION` | `0.4.0-rc.1` | DSH 请求头 `x-client-version` |

## 节点说明

### 节点1 选文与清理

- 只取 `duplicate_of IS NULL` 的文章，按发布时间倒序。
- 任务唯一键是 `(article_id, content_hash, extractor_version)`。该版本已有 `ready`、`needs_review` 或 `not_recruitment` 任务的文章跳过；`failed`、遗留 `running` 和未处理文章进入待办。
- 每次运行先获取 PostgreSQL advisory lock（键 `recruitment_extraction`）。同一数据库另一个抽取进程在运行时，本次以 `EXTRACTION_ALREADY_RUNNING` 退出，不重复调用模型。
- 进入时清理已标记为重复的文章：删除其机会行，并把其已完成任务标为 `superseded`（错误码 `ARTICLE_DUPLICATE`）。
- 正文变化产生新的 `content_hash`，会重新处理；旧成功任务标为 `superseded`，不再参与续跑判断。

### 节点2 模型抽取

- 提示词在 `SYSTEM_PROMPT`，要求只输出一个合法 json 对象，规定字段定义、字典取值、截止语境、岗位拆行、证据摘录、置信度和“只依据原文不猜测”。
- 正文超过 `LLM_MAX_BODY_CHARS` 时截断并注明。
- 一次调用失败不重试、不循环：该文章任务记 `failed` 并写入错误码（`LLM_HTTP_xxx`、`LLM_TIMEOUT`、`LLM_NETWORK`、`LLM_EMPTY`、`LLM_BAD_RESPONSE`、`LLM_JSON_PARSE`、`LLM_SCHEMA`），其他文章继续；下次重跑会处理失败与未完成任务。

模型输出结构：

```json
{
  "is_recruitment": true,
  "notice_type": "校园招聘|社会招聘|实习|招聘公告",
  "company": { "name": "...", "type": "...", "industry": "..." },
  "recruitment_start_date": "YYYY-MM-DD|null",
  "deadline": { "kind": "fixed|rolling|until_filled|long_term|unknown", "date": "YYYY-MM-DD|null", "time": "HH:MM|null", "start_date": "YYYY-MM-DD|null", "start_time": "HH:MM|null", "ambiguous": false, "text": "原文片段" },
  "locations": ["城市或省份"],
  "work_mode": "远程|混合|null",
  "positions": [{ "title": "...", "headcount": 12, "headcount_text": "12人", "education": "...", "majors": [], "salary_text": null, "locations": [], "deadline": null, "requirements": [], "evidence": "..." }],
  "graduation_years": ["2027"],
  "experience": "应届|null",
  "application": { "method": "网上报名|邮箱报名|现场报名|null", "url": null, "email": null },
  "requirements": [],
  "multi_entity": false,
  "evidence": [],
  "confidence": 0.9
}
```

### 节点3 校验归一化

程序不生成内容，只校验和归一化模型输出：

- `is_recruitment` 必须是布尔值；`false` 时该文章任务记 `not_recruitment`，不产生机会行，并删除该文章所有既有机会行（任何版本、任何正文哈希）。`positions` 必须是数组，否则记 `LLM_SCHEMA`；空数组产生一行带 `positions_missing` 的复核记录。
- 单位类型、行业、工作模式、申请方式、截止类型的取值必须在字典内，否则置空（不猜测）。公告类型不在字典内或缺失时按 `招聘公告` 处理。
- 单位名以“有限责任公司/股份有限公司/有限公司”结尾时，单位类型不得为 `社会组织` 或 `事业单位`，否则置空并记 `company_type_missing`。
- 单位名去掉首部“关于”和首尾书名式括号；含句读、描述性连接词（作为、旗下、加入、隶属、我们等）或超过 60 字的单位名判为污染并置空。
- 岗位名去掉首部序号（如 `1、`、`（一）`）、尾部括号中的人数/招聘/薪酬说明和尾部年薪数字；含句读或超过 120 字置空。
- 日期规范化成 `YYYY-MM-DD` 并拒绝不存在的日期；时间规范化成 `HH:MM:SS`（支持 24:00）。`fixed` 但没有有效日期时按 `unknown` 处理；`ambiguous=true` 时按 `unknown` 处理。
- 非固定截止类型守卫：`long_term` / `until_filled` / `rolling` 必须在 `deadline_text` 中分别找到长期/全年/招满/录满/滚动/随时等对应措辞，否则按文本推断或记为 `unknown`。
- 多岗位地点守卫：多岗位公告的文章级地点多于 1 个且岗位没有独立地点时，记 `position_location_unresolved` 进入复核，避免把文章级城市群套到每个岗位。
- 截止依据守卫：有 `deadline_text` 时，具体截止日期必须能在文本中找到对应月日（如“1月10日”“2026.12.31”“2027-01-10”）或相对天数表述（如“发布之日起30个自然日”）；否则撤销日期，并按文本中的“招满/录满/全年招聘/长期招聘/滚动”等措辞改判 `until_filled` / `long_term` / `rolling` 或 `unknown`。
- 地点守卫：`locations` 中的学段/学部（小学部、初中部、高中部、幼儿园）、职位层级（省市、县乡、省直机关等）、考点/活动地点、门牌街道地址一律剔除；剔除后为空即 `location_missing`。
- 岗位级截止：只有模型明确给出非 unknown 的类型、日期或 ambiguous=true 才算岗位级截止。岗位级截止归一化成 unknown 或 ambiguous 时不会回退到文章级截止，该行按 `deadline_missing` / `deadline_ambiguous` 进入复核。岗位未给出截止时沿用文章级截止。
- 开始日期：`recruitment_start_date` 取文章级 `recruitment_start_date`，否则取截止区间的开始日期；岗位有独立截止时优先用岗位截止的开始日期。开始日期晚于该行截止日期记 `date_range_invalid`。
- 申请链接只接受 http/https；邮箱做基本格式校验。
- 岗位数组最多 200 个；人数必须是 0 到 100000 的整数。
- 每行 confidence 取 0 到 1，默认 0.5；低于 `LLM_MIN_CONFIDENCE` 记 `low_confidence`。

每行机会记录写入 `extraction_source='model'`。

### 节点4 写库

- 若模型返回 N 个岗位，一篇公告生成 N 行机会记录，`opportunity_no` 为 1 到 N；每个岗位一行，使用该岗位自己的名称、人数、学历、专业、工作地、截止（岗位未填工作地或截止时沿用文章级）。
- 模型没有列出岗位（空数组）时生成 1 行带 `positions_missing` 的复核记录，`position_title` 为空。
- 每篇文章一个事务：先删除该文章该版本多余的 `opportunity_no` 行，再逐行 upsert，随后删除同一 `article_id` 下其他 `content_hash` 或其他 `extractor_version` 的机会行，并把对应已完成任务标为 `superseded`（错误码 `SUPERSEDED_BY:<version>`），最后更新当前任务状态。
- 任务状态：有至少一行 ready 为 `ready`，否则为 `needs_review`；模型判定非招聘为 `not_recruitment`；被其他版本/哈希替换为 `superseded`；调用或写库失败为 `failed` 并记录错误码。
- 切换回旧版本时，旧版本任务已是 `superseded`，不会因残留的完成状态被误跳过，会重新抽取并成为当前版本。

## ready 门槛与 review_reasons

一行机会记录只有在没有以下任何原因时才标记 `ready`：

| review_reason | 含义 |
| --- | --- |
| `company_name_missing` | 单位名为空或被判为污染 |
| `company_type_missing` | 单位类型为空或不在字典内 |
| `company_industry_missing` | 单位行业为空或不在字典内 |
| `deadline_missing` | 截止类型为 unknown（含岗位级截止无法解析） |
| `deadline_ambiguous` | 模型标记存在无法归属的多个截止 |
| `deadline_before_published` | 固定截止早于文章发布时间 |
| `date_range_invalid` | 开始日期晚于截止日期 |
| `location_missing` | 该行没有工作地点 |
| `multi_entity_notice` | 模型判断公告同时为多个独立单位招聘 |
| `low_confidence` | 模型置信度低于阈值 |
| `position_title_missing` | 该行没有岗位名（所有岗位行都必须有岗位名才能 ready） |
| `positions_missing` | 模型没有返回任何岗位对象 |
| `position_location_unresolved` | 多岗位公告的文章级地点多于 1 个，而模型没有给该岗位独立地点，无法确定该岗位在哪个城市 |

`ready` 是规则级可用，不等于人工事实核验。

## 运行与展示

在仓库根目录执行（`.env` 与系统环境变量都可；默认 DSH 账号模式先确保当前 DSH 已登录 DeepSeek）：

```powershell
$env:DATABASE_URL='postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo'
npm run extract:run
npm run extract:render
```

`extract:run` 输出运行摘要 JSON（`scanned`、`alreadyProcessed`、`processed`、`notRecruitment`、`opportunities`、`ready`、`needsReview`、`failed`）。有失败文章时进程退出码为 2，配置、缺令牌或已有进程在运行等致命错误退出码为 1。进度逐篇打印到标准错误。

`extract:render` 读取 `recruitment_opportunities`，写出只读静态多维表格 `docs/recruitment-multidim-table.html`（`--output` 可指定路径；连接串取 `RESULTS_DATABASE_URL` 或 `DATABASE_URL`）。页面按岗位逐行展示来源、公告、单位、岗位、类型、行业、发布时间与开始日期、截止、地点、人数、学历、专业、届别、薪酬、申请方式（含链接/邮箱）、条件与证据、状态、复核原因、抽取版本和置信度，支持按来源、状态、类型、行业和关键词筛选；空表时显示空状态而不是空白表格。生成器只读，不修改数据。

只读查看结果分布：

```sql
SELECT extractor_version, status, count(*) FROM recruitment_opportunities GROUP BY 1,2 ORDER BY 1,2;
SELECT article_title, company_name, position_title, deadline_kind, deadline_date, locations, review_reasons
FROM recruitment_opportunities WHERE status = 'ready' ORDER BY deadline_date NULLS LAST;
```

## 测试

```powershell
$env:DATABASE_URL='postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo'
npm run test:extraction
```

共 28 项（`tests/extraction.test.js` 24 项 + `tests/extraction.e2e.test.js` 4 项：2 项数据库端到端 + 2 项纯渲染测试）。不设置 `DATABASE_URL` 时 26 项通过、2 项数据库用例跳过。

- 单元测试：配置默认值、DSH 令牌读取、公司制企业类型守卫、提示词与正文截断、模型 JSON 解析、日期时间归一化、单岗位 ready、多岗位拆行（岗位级截止与地点）、非招聘 `not_recruitment`、缺字段复核、单位名污染拒绝、公司制企业类型守卫、地点守卫、截止文本依据守卫、非固定截止措辞守卫与多城市岗位地点复核、低置信度与多主体、截止类型归一化、发布前截止与倒置区间、多岗位缺岗位名、岗位级截止失败不回退、开始日期参与区间校验、positions 非数组与空数组、岗位名清洗、DSH Messages 请求格式与关闭思考、OpenAI 请求格式与传输错误、无效 JSON 输出。
- 端到端数据库用例（需要 `DATABASE_URL`，各自创建随机临时 schema 并在结束时删除，不写入 `extract_demo`）：本地 HTTP 模型替身验证请求格式、每篇一次调用、多岗位拆行、`not_recruitment`、HTTP 500 失败隔离、失败文章重跑、已完成文章不再调用模型，并在真实解析表上执行 `SELECT_SQL` 和渲染；清理场景验证正文哈希变化删除旧行、重复文章清理、版本切换后旧任务 `superseded` 且切回旧版本会重新抽取；2 项纯渲染测试验证 HTML 转义、空状态以及每个申请方式单元格的标签闭合。

## 边界与已知限制

- 入库正文是采集阶段 `.text()` 后的纯文本，表格结构已被压平；模型只能依据压平文本推理岗位表，无法读取附件、图片或 PDF。该边界没有改变。
- 每篇文章只调用一次模型，不重试、不纠正重问；当次失败直接记 `failed`，下次重跑再处理。
- 默认 DSH 账号模式依赖本机 DSH 已登录的 DeepSeek 账号；令牌只读不写，未登录时报 `LLM_CONFIG_MISSING` 并退出。需要用 API Key 时设置 `LLM_API_KEY` 即可切换到 OpenAI 兼容模式。
- 换模型、改提示词或改校验后应提升 `EXTRACTOR_VERSION`（当前 `llm-v7`），否则同文章同哈希已完成任务会被跳过。
- 旧规则抽取 `rules-v7` 的实现已被本工作流替换，不再保留规则分支；`server/extraction/view.js` 是早期未使用的旧脚本，不参与流程。
- 同一数据库同一时间只允许一个抽取进程（advisory lock）；同一版本并发启动第二次会直接退出。
