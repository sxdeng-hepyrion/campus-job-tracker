# 高校就业网采集

更新时间：2026-12-15（Asia/Shanghai）。

## 范围

新增 `campus` 来源类型，用通用模板执行器读取 `config/campus-sites/*.json` 中的学校模板，采集复旦大学、上海交通大学、浙江大学、南京大学、中国人民大学五校就业网近 30 天发布的公告和招聘资讯。结果持久化到 PostgreSQL 的 `collection_articles`、`collection_evidence`、`collection_sources` 等表，正文存入 `collection_articles.body`，复用正文去重、URL 去重、`freshness` 标注、来源运行记录和失败退避。文章仍是候选信息，不会自动发布到公开职位库。

PostgreSQL 是采集结果的唯一存储和增量判断依据。采集流程不生成 JSON/CSV 结果文件。需要直接查看数据库中的正文时使用 `npm run collect:articles -- --content --source campus:fudan --days 30 --limit 10` 这类命令。

微信公众号方法已冻结：三条公众号来源保持禁用并标记 `frozen:true`，默认搜索查询已移除 `site:mp.weixin.qq.com`。高校采集不调用 WeRSS，也不跟随页面中的微信公众号外链去抓取公众号文章。

本次演示采集公告/资讯类内容；逐岗位表不纳入本轮：

- 交大“招聘信息”列表 `zpxx` 是公司级岗位列表，匿名时每页最多 10 条且翻页深度受限；
- 浙大“招聘岗位”和南大岗位表是逐职位记录，字段和量级与公告不同，需要独立的岗位模型，后续再接入。

## 五校接口

| 学校 | 官方入口 | 使用的公开接口 | 发布日期字段 | 详情与正文 |
| --- | --- | --- | --- | --- |
| 复旦 | `https://career.fudan.edu.cn/` | `POST /mobile.php/Article/getlist`、`POST /mobile.php/enrollment/getlist` | `addtime`（Unix 秒） | `POST /mobile.php/Article/detail`、`/enrollment/detail`；鉴权锁来自 `GET /mobile.php/wx/getselock` |
| 上海交大 | `https://www.job.sjtu.edu.cn/` | `POST /career/news/search/{tzgg,zpgg}` | `releaseDate` | `POST /career/news/data/{newsType}/{newsId}` 的 `newsContent` |
| 浙大 | `https://www.career.zju.edu.cn/` | `POST /web/wsjysc/lbxq/getTzggPageList`，传 `lmid`、`kssj`、`jssj` | `fbsj` | `GET /web/wsjysc/lbxq/getTzggxq/{xwid}` 的 `xwnr` |
| 南大 | `https://job.nju.edu.cn/` | `GET /api/career/content/informations`、`GET /api/career/job/recruitments` | 资讯 `publishedAt`；招聘公告 `applyAt` | 列表中的 `content` / `intro` |
| 人大 | `https://career.ruc.edu.cn/` | `POST /open/api/v1/posts`，传 `current`、`size`、`category` | `publishTime` | `POST /open/api/v1/posts/show` 传 `category`、`post_id`，取 `data.content` |

这些差异由模板 JSON 描述，执行器统一处理登录锁、分页、日期区间、字段取值和详情请求。复旦接口需要页面自身公开使用的学校标识和访问锁，不涉及用户登录；锁有时效，模板执行器在过期前自动刷新，并在鉴权失败时重试一次。交大列表请求按页面要求传递 `X-Requested-With` 和表单内容类型。浙大列表接口支持服务端日期区间，南大列表接口按页读取后在本地过滤日期。人大接口有站内发布和外部链接两类条目，模板用 `accept` 只保留 `sourceFlagValue` 为 `local_station` 的站内文章；人大详情页使用 hash 路由，文章 URL 直接保留 `#/...` 路由部分。

## 采集栏目

| 学校 | 采集栏目 |
| --- | --- |
| 复旦 | 重要通知、新闻动态、公示公告；校招公告的企业招聘、公招、事招三类 |
| 上海交大 | 通知公告、招聘公告 |
| 浙大 | 综合招聘信息、实习实践、院系招聘活动、活动通知、公示公告 |
| 南大 | 新闻动态、基层就业、公共部门、国央企、国际组织、国防科工、专精特新；校园招聘公告 |
| 人大 | 就业手续、就业新闻、实习实践活动、职业指导活动、招聘活动、校地校企合作、校友风采；只下载站内正文，外部链接不抓取 |

栏目可通过来源配置的 `feeds` 数组限定，例如只采复旦的公示公告和校招公告：

```json
{
  "type": "campus",
  "site": "fudan",
  "name": "复旦大学就业信息网",
  "url": "https://career.fudan.edu.cn/",
  "intervalMinutes": 1440,
  "feeds": ["public", "enroll-enterprise"]
}
```

`feeds` 的可用键由 `config/campus-sites/<site>.json` 中的 `feeds` 数组定义；未知键会报 `UNKNOWN_CAMPUS_FEED`。`maxPages` 可选，用于在模板值的基础上限制翻页数。

## 时间窗口与字段

每次运行以当时时间向前 30 天作为窗口，由 `config/collection.json` 顶层的 `freshnessDays` 控制。带日期但没有时区的字段按北京时间解释，Unix 秒时间戳直接转换；窗口外的记录不请求详情、不入库。没有可核验发布日期的记录不当作近一个月信息。详情正文以完整纯文本写入 `collection_articles.body`，HTML 标签不会进入正文；正文只从数据库读取，不生成导出快照。附件、PDF、Word 和图片 OCR 不在本轮范围内。

GBK 等非 UTF-8 页面和接口由现有网络层按响应编码解码。所有请求都经过现有的公网地址校验、超时和体积上限；不登录、不绕过验证码或匿名访问限制。

## 数据库持久化与有序增量

文章元数据、完整正文、发布时间、分类和去重关系保存在 `collection_articles`，来源关系保存在 `collection_evidence`，来源健康度和下次运行时间保存在 `collection_sources` 与 `collection_source_runs`。采集器只从数据库判断已有内容，不读取 JSON/CSV 结果文件。

正文使用 `collection_articles.body` 的 `text` 列保存，不单独建全文索引；当前五校实跑 372 条正文合计 700,452 字符，数据库备份会一并包含正文。读取正文使用 `collect:articles -- --content`，不生成文件。

列表文章按新到旧排列。模板打开 `incremental.stopOnKnown` 后，执行器按列表顺序检查文章是否已入库：

- 每页只把本页候选 URL 批量交给 `knownUrls` 回调；`collect.js` 以最多 500 条一批查询 PostgreSQL，不把该来源的全部历史 URL 预加载到内存。
- 遇到已入库 URL，先跳过详情并计入 `skippedExisting`，再继续检查后续 3 个合格候选。这 3 个也都已入库，即连续命中 4 个已入库条目时，立即停止该 feed 的翻页和后续详情请求；如果后面有未入库条目，则继续处理并重置连续命中计数。
- `accept` 过滤掉的条目（例如人大的外部链接）不参与这 3 个确认项；同轮内的重复 URL 也不重复请求。
- 同一轮内的 URL 去重使用规范 URL 的 128 位 SHA-256 截断键，不再保存整条 URL 字符串；每个来源的扫描深度仍受模板 `maxPages` 和全局 `maxArticles` 约束。
- 新 URL 才请求详情、抽取正文并写入数据库；新 URL 与旧文章正文重复时，仍沿用正文指纹和近似标题去重，标记 `duplicate_of`。

当前五个学校模板都设置 `"incremental": { "stopOnKnown": true, "confirm": 3 }`。`confirm: 3` 表示“命中后继续确认后面 3 个候选”。这一确认窗口用来容忍列表顶部少量置顶或特殊条目；如果某站点的列表顺序不可靠，可在模板或某个 feed 上关闭 `stopOnKnown`，或把 `confirm` 调大。常规读取仍会请求列表页，但命中确认后不会再翻更老的页，也不会为旧文章请求详情。

`collection_evidence(source)` 上有来源索引，`collection_articles.url` 上有唯一索引，增量查询按来源 URL 批量执行。`--due` 到期判断和来源失败退避仍由 `collection_sources.next_run_at` 管理。要强制重新下载已入库文章，可在数据库中删除对应证据/文章后重跑；默认流程不做这种删除。

## 运行

确认 `.env` 中有可连接的 `DATABASE_URL`，并已执行过 `npm run db:migrate`：

```powershell
$env:DATABASE_URL = 'postgresql://用户:密码@主机:端口/数据库'
npm run collect:campus
npm run collect:campus -- --due
npm run collect:report
npm run collect:articles
npm run collect:articles -- --content --source campus:fudan --days 30 --limit 10
npm run collect:sources
```

`collect:campus` 只运行配置中已启用的 `campus` 来源，退出码 `0` 表示全部来源成功，`2` 表示存在 partial 或失败，`1` 表示启动或配置故障。报告中的 `feeds` 给出每个栏目读取的页数、入库数、跳过已入库数（`skippedExisting`）、过滤数（`skippedFiltered`）、是否命中有序增量停止（`incrementalStopped`）和错误码；来源行也有合计。`collect:run` 和 `collect:worker` 也会自动包含已启用的高校来源。

`collect:articles --content` 从数据库读取最近文章；`--source` 可用 `campus:fudan` 这样的来源键过滤，`--days` 按发布时间过滤，`--limit` 默认 50、最大 500。这个命令是数据库内容的查看入口，不生成文件。

## 定期工作流

已有 worker 会按 `collection_sources.next_run_at` 调度所有启用的来源，高校来源默认间隔为 1440 分钟，因此可以直接常驻：

```powershell
npm run collect:worker
```

也可以注册每天运行一次的 Windows 任务计划：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\collection\register-campus-task.ps1 -Time 08:30
```

脚本会检查 `.env` 中的 `DATABASE_URL`、定位 `node.exe`，并创建每天运行 `server/collection/cli.js campus` 的任务。任务以当前 Windows 用户交互登录运行，需要登录会话和使用中的 PostgreSQL；卸载任务用同一脚本加 `-Unregister`。服务器环境继续使用 `collect:worker` 和进程管理器，示例见[自动归集说明](collection.md)。

Windows 任务注册依赖任务计划程序的 CIM 权限。若执行时出现“拒绝访问”，改用 `collect:worker` 常驻，或在任务计划程序图形界面中创建同样动作：程序为 `node.exe`，参数为 `--env-file-if-exists=.env server/collection/cli.js campus`，起始目录为本仓库根目录。当前 DSH 沙箱中的注册调用会被权限拒绝；已检查脚本语法和配置校验，实际注册需要在有权限的普通 PowerShell 会话中执行。

首次运行会扫描窗口内的列表页；后续运行从第一页开始，命中已入库 URL 并在确认后续 3 个候选也已入库后停止继续翻页，详情请求只针对新 URL。正文相同的候选文章仍会在新 URL 入库时标记重复。来源的 `last_success_at`、`next_run_at`、`fail_count` 按原有规则维护。需要更换窗口时修改 `freshnessDays`，需要限制某校栏目的翻页深度时在来源配置中设置 `maxPages`（不会超过模板内的上限）。

## 演示实跑

2026-12-15 使用独立测试 schema 实跑五校真实接口（30 天窗口）。结果：

- 入库 372 条，去重后 302 条；372 条均标注为 `fresh`，正文全部非空，合计 700,452 字符，发布日期在 2026-11-16 至 2026-12-15 之间。
- 复旦 193 条：公示公告 14、企业校招公告 177、公招 1、事招 1；重要通知和新闻动态在窗口内为 0。
- 上海交大 1 条：通知公告 0、招聘公告 1。匿名只能读取每类前 5 页（每页 10 条），来源状态为 partial，错误码 `PAGE_LIMIT_REACHED`。
- 浙大 10 条：综合招聘信息 6、活动通知 3、公示公告 1；部分条目只有外链或正文为空，按 `CONTENT_UNAVAILABLE` 跳过。
- 南大 163 条：新闻动态 7、基层就业 10、公共部门 2、国央企 4、校园招聘公告 140；部分条目正文为空或需登录，按 `CONTENT_UNAVAILABLE` 跳过。
- 人大 5 条：就业手续 3、招聘活动 2；来源状态为 `ok`，但外部链接按 `accept` 过滤，当前窗口内其他栏目没有站内文章。
- 本次运行整体的 `status` 为 `partial`，原因已定位到交大匿名翻页上限和部分条目正文不可用，不是流程中断。运行摘要输出到终端，逐条数据与完整正文只保存在本次独立测试库的临时 schema 中，测试结束删除，不生成 JSON/CSV 快照文件。

另外用正式 CLI 在隔离 schema 中只运行复旦“公示公告”，连续运行两次：第一次入库 14 条；第二次从第一页命中已入库文章，继续确认后续 3 个候选也已入库后停止继续翻页，新增 0 条且报告 `skippedExisting: 4`、`incrementalStopped: true`、只读取 1 页。`collection_articles` 和该来源的证据行数保持 14，`collection_source_runs` 增加为 2，来源健康状态和下次运行时间正常更新。这说明定期重复运行会从数据库识别已有 URL，跳过详情请求并复用原有去重路径。

## 验证

```powershell
npm run test:collection
# 独立测试库，不能指向保存个人记录的库
$env:TEST_DATABASE_URL = 'postgresql://测试账号:密码@主机:端口/独立测试库'
npm run test:campus:integration
npm run test:campus:live
```

`test:collection` 当前 29 项，覆盖模板加载、五校模板的请求/鉴权/日期窗口/分页/详情解析、人大外部链接过滤与 hash 路由、配置校验、微信冻结状态、有序增量的“确认后续 3 个”分支，以及“临时新增一个 demo 学校模板”的路径。`test:campus:integration` 连接独立 PostgreSQL schema，连续运行两次，验证第二次不新增文章、`skippedExisting` 增加且文章详情请求次数不增加。`test:campus:live` 使用随机 schema 连接独立测试库，真实请求五校接口，只把正文保存在 `collection_articles.body` 并断言全部非空，打印摘要后删除 schema；它不生成 JSON/CSV 结果文件。`test:campus:live` 退出码 2 表示存在 partial。

## 限制

- 交大匿名接口每页最多 10 条，约第 6 页开始要求登录，因此只能取得每类前 50 条；来源会保持 partial，不假装覆盖整个月。
- 浙大部分通知的正文只在外部链接或图片中，模板执行器不跟随微信公众号外链，正文为空时不入库。
- 复旦部分校招公告详情正文为空或只有附件，按 `CONTENT_UNAVAILABLE` 跳过；这些条目不进入入库数。
- 人大公开接口中有大量条目是公众号或其他外部链接，模板只保留 `local_station` 站内文章；当前 30 天窗口只入库 5 条站内正文，其余按 `accept` 过滤。
- 南大“校园招聘公告”的日期字段是 `applyAt`，本演示把它当作申请/发布时间使用；页面展示时应保留来源字段含义。
- 列表接口可能调整字段或权限；模板执行器失败时会保留原有健康记录和错误码，不会用空结果覆盖成功状态。

## 扩展新学校

各校流程已经抽象为 `server/collection/campus/template.js` 的通用执行器，学校差异放在 `config/campus-sites/<site>.json`。新增学校只需两步，不需要改 JavaScript：

1. 新增 `config/campus-sites/<site>.json`，文件名与模板 `id` 一致；按同校现有模板填写 `baseUrl`、`headers`、`feeds`，每个 feed 提供 `titleField`、`dateField`、`urlTemplate`、`list`，以及 `contentPath` 或 `detail`。
2. 在 `config/collection.json` 的 `sources` 增加 `{ "type": "campus", "site": "<site>", "name": "...", "url": "https://...", "intervalMinutes": 1440 }`。重启 worker 或运行 CLI 后模板自动加载。

模板执行器支持的主要能力：

- `auth`：先请求令牌接口，从响应路径取令牌和过期时间，放入后续请求头，过期前刷新并在匹配 `retryPattern` 的鉴权失败时重试一次。
- `list`：GET/POST、查询/表单/JSON、分页参数位置（query 或 body，起始页可配置）、页大小、`maxPages`、总数路径，以及按 `kssj/jssj` 这样的字段注入日期区间。
- `response`：约定成功字段与值，并可把特定业务码映射为 `LOGIN_REQUIRED` 等稳定错误码。
- 字段映射：`titleField`、`dateField`、`urlTemplate` 支持 `{字段名}` 占位符；行字段优先，缺失时使用 feed 的 `params`；请求头也支持 `{auth.token}` 等变量。
- 详情：可配置 GET/POST、查询/表单/JSON、内容字段路径列表和标题回退字段；列表已带正文的站点可直接用 `contentPath`。
- `accept`：按行字段值过滤，例如 `{ "field": "sourceFlagValue", "values": ["local_station"] }` 只保留站内正文，过滤掉的条目计入 `skippedFiltered`。
- `incremental`：控制有序增量停止，例如 `{ "stopOnKnown": true, "confirm": 3 }`。
- URL 的 `#/route?...` hash 路由会保留在规范 URL 中；普通锚点仍会移除。

占位符示例：`urlTemplate: "/notice/{id}"`、请求体 `"id": "{id}"`、请求头 `"auth": "{auth.token}"`。`list.page` 使用 `{ "param": "page", "in": "query", "start": 0, "sizeParam": "size", "size": 50, "maxPages": 10 }`；日期区间使用 `{ "startParam": "kssj", "endParam": "jssj", "in": "body", "format": "date" }`。现有复旦、交大、浙大、南大、人大模板就是完整示例；其中人大模板还演示了 `accept` 过滤和 hash 路由。

新增或修改模板后，`loadCampusTemplates` 会在进程启动时校验文件并在控制台报 `INVALID_CAMPUS_TEMPLATE` 或 `UNKNOWN_CAMPUS_SITE`。测试可参考 `tests/campus.test.js` 里“a new school is a JSON template…”用例，它用临时 `demo.json` 证明只靠模板即可跑通列表、详情和增量跳过。
