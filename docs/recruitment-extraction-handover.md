# 招聘内容抽取交接文档

交接时间：2026-12-30（LLM 工作流接手后更新）  
当前抽取版本：`llm-v7`（LLM 单工作流；旧 `rules-v7` 规则分支已移除）  
工作目录：`C:\Users\hyperion\Desktop\academic\工作-简历网站`

## 2026-12-30 最新状态（优先阅读）

- 解析不再使用规则迭代。`server/extraction/extract.js` 已改写为 LLM 单工作流：选文 → 单次模型抽取（JSON 输出）→ 确定性校验归一化 → 按岗位逐行写库。没有 agent 循环、工具调用、子代理或多模型协作。
- 模型默认直接使用当前 DSH 登录的 DeepSeek 账号（`deepseek-flash`，`https://api.deepseek.com/anthropic/v1/messages`，请求带 `x-dsh-auth-token`，默认关闭思考模式以避免输出截断）；设置 `LLM_API_KEY` 或 `LLM_PROVIDER=openai` 可切换为 OpenAI 兼容接口。
- 真实抽取已完成：250 篇非重复文章 → 28 篇 `ready`、193 篇 `needs_review`、29 篇 `not_recruitment`，失败 0。
- `recruitment_opportunities` 现有 `llm-v7` 结果：1600 个岗位行，来自 221 篇公告；218 行 `ready`、1382 行 `needs_review`。`rules-v1` 至 `rules-v7` 的任务历史仍保留，旧的 `rules-v7` 机会行已清空。`collection_articles` 中 250 篇非重复文章未受影响。
- 展示页已用 `npm run extract:render` 重新生成：`docs/recruitment-multidim-table.html`，1600 行、218 ready；按岗位逐行展示申请方式、薪酬、专业、届别、条件与证据等字段。
- 工作流说明与 ready 门槛见[抽取流程](recruitment-extraction.md)；测试 28 项通过（24 项单元测试 + 4 项端到端/渲染测试，其中 2 项数据库用例使用临时 schema；不设置 `DATABASE_URL` 时这 2 项跳过，26 项通过）。非招聘任务状态为 `not_recruitment`，续跑不再处理的文章计入 `alreadyProcessed`。
- 独立复核记录见[复核记录](recruitment-extraction-review.md)。`llm-v7` 最终独立复核仍发现 ready 中 6/218 行（2.75%）明确错误，全部在 `9d2e8b8b`（5 行增城院区岗位地点写成广州、1 行中医儿科医生与人数合并）；该记录还列出需人工确认项（单位性质依据不足、岗位名口径等）。在修正这些行和人工确认项前，不得把 ready 当作已核验职位直接发布。
- 以下 rules-v7 段落保留为历史记录，数值与 ready 列表不再代表当前库。

## 先看结论（rules-v7 阶段，历史）

`rules-v7` 只在当前真实数据上完成过验证，不能当作泛化保证：

- 当前 30 天窗口、五校采集的非重复文章 250 篇。
- 27 篇被标题级非招聘过滤排除。
- 223 篇进入解析表：6 条 `ready`、217 条 `needs_review`、抽取失败 0。
- 第三轮独立复核只确认了这 6 条 ready 和上一轮点名的具体修复项；217 条 needs_review 中仍有字段缺口和部分公司名污染。
- 20 项抽取测试是基于已发现问题写的回归用例，不是全量准确率证明。新数据、新公告模板、新格式仍可能产生新错误。

接手时先把这个前提下放：当前交付的是可继续迭代的规则原型、真实数据库快照和复核记录，还不是“招聘内容抽取已经全部正确”的系统。

## 第一步读什么

1. 本文件。
2. [抽取流程](recruitment-extraction.md)。
3. [三轮独立复核记录](recruitment-extraction-review.md)。
4. [抽取规则实现](../server/extraction/extract.js)。
5. [抽取回归测试](../tests/extraction.test.js)。
6. [多维表格快照](recruitment-multidim-table.html)。

## 阶段边界

- 抓取阶段写 `collection_articles`、`collection_evidence`、`collection_sources`、`collection_source_runs` 等采集表。
- 解析阶段只读取已入库正文，写自己的 `recruitment_extraction_jobs` 和 `recruitment_opportunities`。
- 解析阶段的 DDL 在 [server/extraction/schema.sql](../server/extraction/schema.sql)，不要写回 `server/collection/schema.sql`。
- 采集配置在 `config/campus-sites/`，采集连接器在 `server/collection/`。抽取规则迭代不要修改采集配置、采集 schema、采集连接器，不要为了补数据重新抓取。
- 当前解析表位于临时演示库的 `extract_demo` schema；没有迁移到正式库。不要把 `recruitment_opportunities` 当成正式库已有表。
- 解析结果写入 PostgreSQL，不写 JSON/CSV 文件。当前 docs 下的 HTML 是结果展示快照，不是生产展示服务。

## 当前真实数据在哪里

临时 PostgreSQL 在 WSL Docker 容器 `campus-pg-demo`，容器停止后数据仍保留，可重新启动：

```powershell
wsl docker start campus-pg-demo
wsl docker ps --filter name=campus-pg-demo
```

连接信息：

```text
postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo
```

交接时（rules-v7 阶段）容器已启动并核对过，解析表状态为（历史，当前 opportunities 为空）：

```text
rules-v7   ready          6
rules-v7   needs_review 217
collection_articles 中非重复文章 250
```

如果容器缺失，以下命令只适用于新建空库；不要删当前容器，否则采集数据和解析结果会丢失：

```text
docker run -d --name campus-pg-demo -e POSTGRES_USER=campus -e POSTGRES_PASSWORD=campus_local -e POSTGRES_DB=campus_demo -p 127.0.0.1:55432:5432 docker.1ms.run/library/postgres:16-alpine
```

注意：WSL 可能在一段时间无进程后停止容器。每次新会话先确认容器运行，再查询或重跑解析。

## 运行与回归

在仓库根目录执行（LLM 工作流需要 `.env` 中的 `LLM_API_KEY`，可选 `LLM_MODEL`、`LLM_BASE_URL`、`LLM_CONCURRENCY` 等，见 `.env.example`）：

```powershell
$env:DATABASE_URL='postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo'
npm run extract:run
```

只处理解析阶段，不触发采集。`npm run extract:run` 的脚本在 `package.json`，入口是 `server/extraction/extract.js`。未配置 `LLM_API_KEY` 时会在写库前报 `LLM_CONFIG_MISSING` 退出。

测试：

```powershell
$env:DATABASE_URL='postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo'
npm run test:extraction
npm run test:collection
```

当前结果：抽取工作流 28 项通过（24 项单元测试 + 4 项端到端/渲染测试，其中 2 项数据库用例使用临时 schema；不设置 `DATABASE_URL` 时这 2 项跳过）；采集单元测试之前为 29 项通过。采集集成测试未在本轮最后再次执行；之前执行过并记录在采集文档中。

查看当前结果分布（只读）：

```powershell
@'
import pg from 'pg';
const c = new pg.Client({ connectionString: 'postgresql://campus:campus_local@127.0.0.1:55432/campus_demo?options=-c%20search_path%3Dextract_demo' });
await c.connect();
console.log((await c.query(`SELECT extractor_version,status,count(*)::int AS n FROM recruitment_opportunities GROUP BY extractor_version,status ORDER BY extractor_version,status`)).rows);
console.log((await c.query(`SELECT article_title,company_name,company_type,company_industry,recruitment_start_date::text AS start,deadline_date::text AS deadline,deadline_time::text AS dtime,deadline_kind,locations,position_title,article_url FROM recruitment_opportunities WHERE status='ready' ORDER BY article_title`)).rows);
await c.end();
'@ | node --input-type=module -
```

重新生成静态多维表格：

```powershell
npm run extract:render
```

生成器是仓库内的 `server/extraction/render.js`，读取 `recruitment_opportunities` 写出 `docs/recruitment-multidim-table.html`。早期位于 `.dsh-tmp/university-jobs/` 的 `build-results-view.mjs` 只是被替代的临时脚本；它不参与正式流程，从解析表重新生成即可，不要重新抓取文章。

## 当前 6 条 ready

| 公告 | 公司/单位 | 类型 | 行业 | 截止 | 地点 | 岗位 | 文章 ID 前缀 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 中国光大集团2027年博士后招收启事 | 中国光大集团 | 企业 | 金融 | 2027-01-31 | 北京 | 空 | 60824c47 |
| 中国建银投资有限责任公司博士后科研工作站2027年博士后研究人员招收公告 | 中国建银投资有限责任公司 | 企业 | 金融 | 2027-01-31 | 北京 | 空 | f094686e |
| 厦门金圆投资集团有限公司2027届管培生招聘 | 厦门金圆投资集团有限公司 | 国企 | 金融 | 2027-01-10 24:00 | 厦门 | 管理培训生 | d74468e9 |
| 山东第一医科大学招收柔性可穿戴传感相关方向博士后 | 山东第一医科大学 | 高校 | 教育 | 长期有效 | 济南 | 柔性可穿戴传感相关方向博士后 | 2f625cb9 |
| 招商银行沈阳分行2027寒假实习生招聘公告 | 招商银行沈阳分行 | 企业 | 金融 | 2026-12-31 23:59 | 沈阳、鞍山、抚顺、丹东、盘锦 | 空 | 3a96f84c |
| 湛江科技学院2026年秋季招聘公告 | 湛江科技学院 | 民办高校 | 教育 | 招满为止 | 广东、湛江 | 专任教师 | 823ac97c |

第三轮复核对以上 6 条的核心字段没有再发现必须降级的事实错误；其中 3 条 `position_title` 为空，是展示字段缺口。

## 规则实现要点

`server/extraction/extract.js` 是单工作流规则抽取，不是多代理。当前没有接入模型。模型兜底没有运行，也没有可用的模型接口配置。

### 招聘识别

- 先做标题级非招聘过滤：面试、笔试、成绩、准考证、体检、考察、公示、宣讲会、招聘会、双选、邀请函、就业手续、档案、推荐表、遗失等。
- 标题招聘词包括招聘、招录、招考、招募、招收、选调、选聘、选拔引进、诚聘、诚邀、人才引进、校招、春招、秋招、管培生、培训生、实习生等。
- 如果标题不是上述词，再检查正文全文的招聘、招收、选聘、招募、应聘、报名方式、报名时间、岗位职责、任职要求、工作地点、简历投递、招聘方向等。
- 标题是岗位名、正文出现岗位、职责、加入、我们、本所、简历、邮箱等招聘证据时，也进入解析。
- 标题过滤会排除部分活动/通知，正文识别会召回带有岗位信息的文章；两者是按当前样本调整的规则，不是分类模型。

### 截止时间

- 优先识别报名、申请、投递、简历、网申语境中的日期和日期区间。
- 日期区间取结束日期和结束时间作为截止，开始日期写入 `recruitment_start_date`。
- 支持 `9:00至12:00`、`24时/24点`、无年份月日、`即日起至`、`自公告发布之日起至`、只有时间的区间。
- 排除成立日、注册资本变更日、落款、发布日期、成绩/笔试/面试/准考证/体检时间、学历学位取得日期、年龄日期、数据统计截止、招聘活动时间。
- 多个不同报名截止会记录 `multiple_deadlines`；找不到明确截止时 `deadline_kind=unknown` 并进入 needs_review。
- `deadline_kind` 当前支持 `fixed`、`rolling`、`until_filled`、`long_term`、`unknown`。

### 公司名、类型、行业

- 公司名先取标题中的单位名，去掉年薪宣传语、引号中的计划名、年份、项目名、招聘动作。
- 标题是“诚聘行政专员”“文员”等泛化标题时，从正文中的公司、学校、医院、研究院等主体名回退。
- 防止“学校招聘”被“校招”截断，处理了“科学院”不是“学院”、“有限公司/集团”优先于学校后缀、“中信证券（山东）”不因“国内外企业”被误判外企等具体问题。
- 类型字典：民办高校、高校、中小学、医疗机构、科研院所、政府机关、事业单位、国企、民企、外企、合资、社会组织、企业。
- 行业字典：教育、医疗健康、金融、公共部门、科研服务、交通物流、信息技术、能源、矿业与冶金、建筑与工程、制造业、文化传媒。
- 类型或行业没有名称/正文依据时留空，不猜测。

### 地点

- 只从工作地点、工作城市、工作地、工作地址、办公地点、上班地点、工作区域、工作地域、用工地点、岗位地点、工作驻地、派驻地点、服务地点、主要工作地点等上下文提取。
- 找不到时，才用地址、校区、学校/研究院/公司介绍中的位置、单位名称做有限兜底。
- 排除了招聘/宣讲/活动地点作为工作地点，排除了“面向南京大学”的学校名误抽，处理了“新东方”的“东方”、“北京市朝阳区”的“朝阳”区、“大连理工大学盘锦校区”同时带出大连等问题。
- 支持“全国”。

### 岗位与多岗位

- `position_title` 只保留有效角色；`岗位`、`英才`、`高层次人才` 等空泛词不写入。
- 多角色合并、附件岗位表、标题里的中小学教师、招聘岗位以线上更新、具体岗位设置见附件、计划信息表等情况，直接标记 `multi_position_unresolved`。
- 当前每篇公告仍生成一条机会记录（`opportunity_no=1`），没有真正按岗位拆行。多岗位只做复核标记，不冒充单岗位。

### ready 门槛

只有以下条件全部满足才标记 ready：

- 公司名、公司类型、公司行业、公告类型有值。
- 截止类型不是 unknown，且没有截止歧义、多截止冲突。
- 至少一个地点。
- 没有多岗位、多主体、日期区间冲突。
- 固定截止不早于发布时间。

否则写 needs_review，并在 `review_reasons` 记录公司名、类型、行业、截止、地点、多岗位、多主体、日期冲突等原因。`ready` 是规则级可用，不是人工法律或事实核验。

## 版本与重跑规则

- 只要修改规则，必须同时提升 `EXTRACTOR_VERSION`，否则相同文章、相同正文哈希、相同版本的任务会被当作已完成而跳过。
- 当前版本是 `rules-v7`。
- 新版本处理完成后，会删除同一文章、同一正文哈希下其他版本的解析结果行；任务表保留历史版本任务记录。
- 不要只手动改 `status` 而不改规则；那会把样例修补误当成抽取质量提升。
- 当前临时库中 `recruitment_opportunities` 只有 `rules-v7` 的行。

## 已知未解决问题

这些问题在第三轮复核后仍然存在，接手后逐项处理，不要默认已解决：

1. 3 条 ready 的 `position_title` 为空：中国光大集团、中国建银投资、招商银行沈阳分行。正文分别对应“博士后”“博士后”“市场营销助理”。
2. 至少 8 条 needs_review 的 `company_name` 取到正文长句片段：
   - 泉州选优生 `002cea67`
   - 青岛青选计划 `b40d3fb8`
   - 北京云智 `0e357961`
   - 上分计划管培生 `67e9a8a6`
   - 跨境电商实习生 `5e261ad3`
   - 香港律师助理 `24dbe398`
   - 气候拓新者 `7206fd16`
   - 中汇人寿 `3065ae42`
   这些记录均为 needs_review，不进入 ready 展示，但公司名仍不可直接消费。
3. 学历、届别、人数等字段不完整：
   - 招商银行沈阳 `education` 只有“本科”，正文是“本科或研究生均可”。
   - 山东第一医科大学 `education` 含“硕士”，正文应聘要求实际是博士学位。
   - 湛江科技学院 4 个专业方向合计 12 人，`headcount` 为空。
   - 光大、中国建银的 `graduation_years` 和 `experience` 只覆盖部分条件，正文还允许近三年取得博士学位者。
4. 多岗位公告未真正拆行，只标记 `multi_position_unresolved`。
5. 附件、图片、PDF 中的岗位表没有解析；招聘会、宣讲会等活动被排除，这是当前流程边界。
6. 当前结果页是静态 HTML 快照，不是在线服务；新版本重跑后必须重新生成。
7. 解析表只在临时 PostgreSQL，不是正式库。

## 建议的接手顺序

1. 先确认容器、解析表和 `rules-v7` 分布，阅读复核记录。
2. 建一个小的真实回归集：至少包含当前 6 条 ready、8 条 company 污染、3 条岗位空值、天津港、顺德一中、航天四院、大连理工盘锦、广州妇儿、辽宁开放大学、新东方、东软、中国建银等。每条保存标题、文章 ID、期望字段和原文依据。
3. 先修 company_name 的正文回退：对夹带年份、加入、作为、项目、旗下、上市及私人公司等描述性片段做拒绝，并优先选择标题中已有品牌/主体与正文实体重叠的候选。每改一次提升版本并重跑。
4. 再补 ready 行的 position_title：博士后类可以从标题/正文岗位标签提取；招商银行沈阳需要从正文“招聘岗位…工作职责 市场营销助理”结构中提取。改动后确认不会把多岗位公告的岗位名误填成单个岗位。
5. 再做真正的多岗位拆行。只有在能从结构化表格或附件中可靠得到岗位行时才拆；不能可靠拆分时继续保留 `multi_position_unresolved`，不要为了增加行数编造岗位。
6. 最后再处理学历、届别、人数、专业、资格等字段。先改测试和规则，再重跑真实库，不要手动改结果行。
7. 每个新版本结束后重新做独立只读复核，并把新发现写回 [复核记录](recruitment-extraction-review.md)。只报告 ready 抽样不足以证明泛化。

## 不要做的事

- 不要在解析阶段重新抓取网站，不要修改采集连接器、采集配置、采集 schema。
- 不要把解析表 DDL 写回 `server/collection/schema.sql`。
- 不要用 `git clean`、`git reset --hard` 清理工作区；仓库里有大量既有未提交文件和临时数据，先确认再操作。
- 不要把临时演示库当成正式库，不要在正式库上直接执行未确认的 DDL。
- 不要因为 6 条 ready 通过就声称全部招聘字段无错误。
- 不要把 needs_review 的公司名、截止、地点等字段直接投到前端。

## 交接时的工作区状态

- 抽取规则、测试和文档均未提交到 Git。
- `server/extraction/` 下有 `extract.js`、`schema.sql` 和早期误复制但当前未作为解析流程使用的 `view.js`，接手时不要混淆。
- 结果页生成器已迁入仓库：`server/extraction/render.js`（`npm run extract:render`）；`.dsh-tmp/university-jobs/build-results-view.mjs` 是被替代的临时脚本。
- 临时数据库容器当前可启动，交接检查时已确认 `rules-v7` 的 223 行。
