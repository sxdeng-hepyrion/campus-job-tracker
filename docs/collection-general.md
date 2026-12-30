# 通用校招信息采集方案

目标：不预设地区或行业，建立一套可以长期运行、持续扩充来源的校招信息采集层。目标检索只是对已存文档的查询视图，不参与采集决策。

## 总体结构

```
来源注册表 collection_sources
    │  每个来源的入口、类型、抓取间隔、游标、ETag、健康状态
    ▼
调度器（按来源 next_run_at 取到期来源）
    ▼
连接器
    ├─ RSS / Atom
    ├─ HTML 列表页 + 同域招聘链接
    ├─ JSON API
    ├─ 高校就业网（campus，声明式模板 + 通用执行器）
    ├─ 微信公众号（WeRSS）
    ├─ 搜索发现（宽泛查询，只产生候选）
    └─ 邮件 / IM（后续）
    ▼
归一化：标题、正文、发布时间、来源、分类
    ▼
去重：URL 规范化 → 正文 hash → 标题/正文近似 → duplicate_of
    ▼
存储：collection_articles + collection_evidence
    ▼
健康度：collection_source_runs、last_success_at、fail_count、backoff
    ▼
发现队列：collection_candidates（pending → active / rejected）
```

## 数据模型

| 表 | 作用 |
| --- | --- |
| `collection_sources` | 来源注册表：`id`、`kind`、`name`、`url`、`enabled`、`interval_minutes`、`next_run_at`、`etag`、`last_modified`、`list_hash`、`cursor`、`config`、健康字段 || `collection_source_runs` | 每次来源运行的状态、条数、报告，用于健康度和排障 |
| `collection_articles` | 文章正文、`published_at`、`freshness`、`content_hash`、`dedup_hash`、`duplicate_of`、发现/核验时间 |
| `collection_evidence` | 文章与来源的关系，支持同一文章多个来源 |
| `collection_candidates` | 搜索发现的新域名/新入口，默认 `pending`，人工确认后转 `active` |
| `collection_targets` | 后续的目标检索视图，不参与通用采集 |

## 采集流程

1. 读取 `config/collection.json` 的 `sources`，同步到 `collection_sources`。配置中移除的来源标记为停用，不删除历史。
2. 调度器查询 `enabled AND next_run_at <= now()` 的来源；`collect:run --due` 只跑到期来源，手工 `collect:run` 跑全部。
3. 对每个来源执行连接器，记录 `collection_source_runs`。
4. 抓到的页面/feed 先做归一化：
   - 标题、正文、发布时间；
   - `canonical` URL；
   - `content_hash`（正文）和 `dedup_hash`（标题+正文归一化）；
   - 分类：`campus`、`event`、`recruitment`、`unknown`。
5. 去重后写入文章和来源证据。
6. 更新来源健康字段：
   - 成功或部分成功：`last_success_at`、`fail_count=0`、`next_run_at=now+interval`；
   - 失败：`fail_count+1`，`next_run_at=now+min(interval*2^(fail_count-1), 7天)`；
   - 保存 `etag`、`last_modified`、`list_hash`。
7. `collection_source_runs` 保留每次运行的报告，`collect:sources` 查看当前健康状态。

## 增量抓取

- **条件请求**：已有 `etag` 或 `last_modified` 时发送 `If-None-Match` / `If-Modified-Since`；返回 304 视为来源本轮无变化，不抓取文章，仍算成功。
- **列表页 hash**：没有条件头时，对列表页正文计算 hash；与 `list_hash` 相同可跳过链接展开。
- **文章级去重**：同一 URL 重复采集只更新 `checked_at` 和证据时间，不新增行；正文变化会更新正文和 hash。
- **高校模板增量**：每页候选 URL 批量查询 `collection_evidence` 关联的已有文章 URL；列表按新到旧排列，命中已入库文章并确认后续 3 个候选也已入库后停止继续翻页，跳过详情请求和重复保存，报告 `skippedExisting` 与 `incrementalStopped`。
- **游标**：来源可在 `cursor` 中保存分页位置，后续连接器按游标继续，不重复抓取旧页。
- **退避**：连续失败的来源指数退避，不阻塞其他来源；人工 `collect:run` 可强制重试。

## 时效标注

文章入库时用 `published_at` 和顶层 `freshnessDays`（默认 30 天）计算 `freshness`：窗口内为 `fresh`，早于窗口为 `stale`，没有可核验日期为 `unknown`。`unknown` 不当作新鲜，也不删除。来源报告同时给出 `fresh/stale/unknown` 计数；`collect:articles` 输出每篇文章的标注。

## 连接器约定

每个连接器输入一个来源记录，输出：

```json
{
  "source": "rss:https://example.org/feed.xml",
  "status": "ok|partial|blocked|failed",
  "count": 3,
  "errors": [],
  "cache": { "etag": "...", "lastModified": "...", "listHash": "..." }
}
```

连接器只负责取原始内容，不负责目标筛选，也不直接把内容写入 `jobs`。所有外部文本按纯文本处理，不作为指令执行。

## 来源类型

| 类型 | 适用 | 增量方式 |
| --- | --- | --- |
| RSS / Atom | 高校就业网、部分企业招聘站 | ETag/Last-Modified、条目 GUID、发布时间 |
| HTML 列表页 | 企业校招官网、政府公告、人才市场 | 列表页 hash、同域招聘链接、分页游标 |
| Sitemap | 有 `sitemap.xml` 的官网、就业网 | Sitemap 的 ETag/Last-Modified、URL 模式过滤、子 sitemap 上限 |
| JSON API | 有公开接口的平台或园区 | 条件请求、GET/POST、字段映射、模板 URL、分页游标 |
| 高校就业网（campus） | 复旦、上海交大、浙大、南大、人大等使用不同公开接口的就业网 | 模板描述鉴权、分页、日期区间和字段；执行器读取公开列表/详情，按发布日期过滤 30 天窗口，并按列表顺序用数据库已有 URL 做文章级增量 |
| 微信公众号（已冻结） | 企业招聘号、地方人才号 | WeRSS 更新接口 + RSS feed；当前不运行 |
| 搜索发现 | 全网发现新入口 | 宽泛查询，只产生 `candidates`，不直接当正文来源 |
| 邮件 / IM | 学校通知、内推群、转发消息 | JSONL 入站桥接，按 URL 去重；不直接登录邮箱/IM |

## 发现与来源准入

宽泛发现查询不设地区行业，按类别跑：校园招聘、校招、秋招、春招、补录、暑期实习、应届生、管培生、国企、央企、事业单位、银行，以及 `site:edu.cn`、`site:gov.cn`。公众号来源与相关查询已于 2026-12-14 冻结，默认配置不再包含 `site:mp.weixin.qq.com`。

搜索结果先写 `collection_candidates`，域名和 URL 为 `pending`。确认是官网、就业网、政府或正规平台后，将其入口加入 `sources`；内容农场、转载站和无法核验的聚合页不进入注册表。

审核命令：

```powershell
npm run collect:candidates
npm run collect:candidates -- --approve https://example.org/job/1
npm run collect:candidates -- --reject https://example.org/job/1
```

`--approve` 会以该 URL 的域名根地址创建一条手工 `web` 来源，后续可手工改成真实招聘列表页；手工来源不受配置文件删除影响。批准后下一次 `collect:run --due` 或 worker 会按来源间隔抓取。

## 健康度

`collect:sources` 输出每个来源的：

- `enabled`、`interval_minutes`、`next_run_at`；
- `last_checked_at`、`last_success_at`、`last_status`、`last_error`、`fail_count`；
- 配合 `collection_source_runs` 查看每次运行的条数和错误。

建议告警条件：连续失败 3 次、超过 2 个抓取周期没有成功、某来源长期 0 新增但列表页 hash 持续变化。

## 实施阶段

1. 来源注册表、健康度、退避、`collect:sources`（已实现）。
2. 条件请求、列表页 hash、`--due` 到期过滤（已实现）。
3. worker 按来源间隔轮询，替代单一每日任务（已实现）。
4. 发现队列的审核/转正命令，新域名自动进入候选（已实现）。
5. Sitemap、JSON API 连接器（已实现）；邮件/IM 通过 JSONL 入站桥接（已实现）。
6. 目标检索视图（地区/行业筛选），只读文章库，不进入采集链路。

## 验收

- 来源重复运行不重复插入，`source_runs` 每次都有记录。
- 304 或列表页 hash 未变时，本轮不抓文章且来源状态为成功。
- 连续失败按指数退避，其他来源不受影响。
- 配置删除来源后只停用，不删除历史文章。
- 搜索发现只产生候选，不直接成为可信来源。
- `collect:run --due` 只运行到期来源；`collect:sources` 能看到健康状态。

## 当前边界

- 采集器不解析 PDF/Word 附件，不执行 JavaScript；政府公告和部分企业官网会因此漏采。
- Sitemap 暂不处理 `.xml.gz` 压缩文件。
- 正文抽取是通用启发式，复杂站点可能需要站点级适配。
- 搜索索引有延迟，不能替代对官网和就业网的直接轮询。
- 公众号受微信限流和授权影响，必须与其他来源隔离；2026-12-14 起公众号来源已冻结，不再探索。
- 高校就业网模板只抓公开接口，不绕过登录、验证码或匿名分页上限；各校接口变化时更新 `config/campus-sites/<site>.json`，新增学校不需要改执行器代码。
- 邮件/IM 通过外部桥接写 JSONL，采集器不直接登录 IMAP 或 IM 账号；桥接本身不在本仓库内。
- 目标检索尚未接入主链路；当前 `targets` 和 `collect:search` 只是后续视图的预研。
