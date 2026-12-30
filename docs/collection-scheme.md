# 校招信息归集方案

本方案解决两件事：每天自动、广泛地发现校招信息，并对重复内容去重、标注时效；给定地区和行业时，能立即做一次定向检索并得到可追溯的结果。采集结果保存在独立的 `collection_*` 表，不写入公开职位库，也不改动个人投递记录。

## 总体结构

```
来源层   企业官网 / 高校就业网(campus) / 公众号(WeRSS，已冻结) / RSS / 搜索API / 人才市场
            │
采集层   collect:run（单次） / collect:worker（每日 08:00，北京时间）
            │  robots、超时、体积、域名间隔、公网地址校验
质量层   URL规范化 → 正文hash → 标题近似 → duplicate_of
            │  发布日期 → fresh / stale / unknown
存储层   collection_articles / evidence / candidates / targets / target_articles
            │
使用层   collect:report / collect:articles / collect:campus / collect:search / collect:targets
```

## 来源与接入

| 来源 | 接入方式 | 时效与频率 | 主要限制 |
| --- | --- | --- | --- |
| 企业官网招聘页 | `sources` 增加 `web` | 每轮检查列表页和同域招聘链接 | 不执行 JavaScript；PDF/Word/Excel 附件暂不解析 |
| 高校就业网 | 声明式 `campus` 模板描述公开列表/详情接口，通用执行器执行；也可继续用 `web`、`rss` | 每轮按来源间隔；当前窗口 30 天；按列表顺序和数据库已有 URL 做增量，命中后确认后续 3 个已入库再停止 | 各校接口结构不同；只抓公开接口，不绕过登录、验证码和匿名分页上限 |
| 微信公众号 | WeRSS + 精确名称订阅（2026-12-14 起冻结） | 不再运行 | 微信限流、需要扫码授权；不再探索或重试 |
| 搜索引擎 | Brave Web Search API | 每轮固定查询 + 目标查询 | 索引有延迟，额度与费用受限，不保证收录全部公众号 |
| 人才市场/人社局 | `web`、`rss` | 每轮 | 公告列表与附件格式不统一 |
| 招聘平台 | 暂不直接抓取 | - | 登录、反爬和平台条款风险；只通过搜索发现其公开原页 |

搜索发现的新域名只保存为 `pending` 候选，不会自动成为可信来源。确认可长期跟踪后，再加入 `sources`。这样既扩大发现面，又保留来源准入。

## 定时与失败处理

`collect:worker` 常驻，按 `config/collection.json` 的 `schedule`（默认 `08:00`，Asia/Shanghai）每日执行。进程启动时若当天已到点但还没有成功运行，会补跑一次。PostgreSQL advisory lock 防止多进程重叠；单个来源失败不会中断其他来源。`run` 退出码 0 表示全部成功或持锁跳过，2 表示部分未成功，1 表示启动故障。报告区分 `ok`、`partial`、`blocked`、`failed`，成功零条和未成功检查不会混为一谈。

电脑关机期间无法采集，重启后需要重新启动 worker；服务器上应由进程管理器负责开机启动和崩溃重启。

## 时效性

- 发布日期从 RSS 的 `pubDate/published/updated`、页面 meta、JSON-LD、`time[datetime]` 和公众号 `#publish_time` 提取，统一存 `published_at`。
- 搜索请求用 `freshness` 限制引擎时间窗，默认 `pm`（最近一个月）。目标可单独设置 `pd/pw/pm/py`。
- `freshnessDays`（默认 30）决定文章标记：窗口内为 `fresh`，早于窗口为 `stale`，没有可核验日期为 `unknown`。
- `unknown` 不当作 `fresh`，也不删除；它表示需要人工判断，而不是旧公告。
- 缺失日期时不用抓取时间冒充发布日期。文章另有 `discovered_at` 和 `checked_at`，用于判断“何时发现、何时最后核验成功”。

## 去重

去重分三层，重复文章保留自己的 URL 和来源证据，只把结果归并：

1. URL 规范化：去掉 `utm_*`、`fbclid/gclid`、`spm`、`share_*` 和公众号的 `from/isappinstalled/scene/srcid/pass_ticket` 等跟踪参数，排序其余参数，忽略 fragment。业务参数和微信身份参数（`__biz/mid/idx/sn`）保留。
2. 正文 hash：标题和正文去掉空白、标点并统一大小写后计算 SHA-256；完全相同即重复。
3. 标题近似：只与最近 45 天、最多 300 篇文章比较。标题先去掉“微信公众号/就业网/官网”等来源后缀，再做字符 bigram 相似度和前缀判断；年份不同直接判为不同。标题相似之外还要求正文前 1200 字的 5-gram 相似度不低于 0.55，降低“同标题不同公司”的误判。

重复文章的 `duplicate_of` 指向最早一篇；报告中的 `unique` 按根文章计数，`duplicate` 是本轮命中的重复次数。近似去重是启发式规则，不能保证零误判；因为证据都保留，误判可以复查，不会丢数据。

## 定向检索（地区 + 行业）

目标至少填地区或行业之一，ID 为 `地区|行业`（只填一项时无多余分隔符）。默认生成 3 条查询；公众号查询已在 2026-12-14 随公众号通道冻结而移除：

```
{region} {industry} {cohort}届 校园招聘
{region} {industry} 校园招聘 {year}
{region} {industry} 校招 应届 招聘
```

`{year}` 为北京时间当前年，`{cohort}` 为次年。目标可用 `queries` 完全覆盖默认模板，也可加 `keywords`（最多 10 个）补充别称，如“贵阳”“贵安”。

相关度 0 至 5：地区和行业出现在标题各加 2 分，只出现在正文各加 1 分；关键词命中最多加 2 分；出现“校园招聘/校招/应届/20xx届”加 1 分。低于 `minRelevance`（默认 2）的结果只计入 `filtered`，不保存文章和目标命中。

一次性检索：

```powershell
npm run collect:search -- --region 贵州 --industry 大数据
npm run collect:search -- --region 贵州 --industry 大数据 --days 14 --min 3
npm run collect:search -- --region 贵州 --industry 大数据 --keywords 贵阳,贵安
```

命令会保存目标、查询、相关度、首次/最近命中时间，并打印报告和相关度最高的 20 条结果。缺少 `BRAVE_SEARCH_API_KEY` 时报告 `blocked`，退出码 2，不会显示“成功零条”。

长期跟踪的目标写进 `config/collection.json`，随每日任务一起运行：

```json
"targets": [
  { "region": "贵州", "industry": "大数据", "keywords": ["贵阳", "贵安"], "freshnessDays": 30, "minRelevance": 2 }
]
```

查看已保存目标及命中数：

```powershell
npm run collect:targets
```

目标报告字段：`discovered` 搜索命中次数，`count` 本轮保存/刷新的命中数，`unique` 去重后根文章数，`duplicate` 重复命中数，`filtered` 相关度不足数，`fresh/stale/unknown` 时效分布。重复运行按 `(target_id, article_id)` 更新 `last_seen_at`，不会增加目标命中行。

## 容量、成本与边界

当前配置每轮最多 1000 篇文章、10 条固定查询、每条 2 页、每页 10 条；请求间隔 1 秒，单请求 15 秒超时，正文上限 2 MiB。每个目标默认 3 条查询，同样受分页和预算约束。定向检索先于宽泛采集运行，与采集共享 `maxArticles` 预算；目标较多时应提高 `maxArticles` 或减少查询。

方案不承诺全网完整覆盖。搜索引擎索引延迟、公众号授权过期、页面改版、验证码、JavaScript 渲染、附件和海报 OCR 都会造成漏采；招聘平台的反爬和条款限制也可能阻断直接采集。采集内容一律视为候选，不自动发布职位；结构化抽取是独立阶段，已实现为 LLM 单工作流，流程见[招聘信息结构化抽取：单工作流](recruitment-extraction.md)，解析程序在独立的 `server/extraction/` 目录中，只读取已采集文章。

## 落地顺序

1. 配置 `.env` 的数据库和 Brave 密钥；高校就业网无需 WeRSS。WeRSS 容器与公众号来源已冻结，仅保留历史部署记录。
2. 运行 `npm run collect:run`，检查 `collect:report` 中每个来源是 `ok`、`partial`、`blocked` 还是 `failed`。
3. 用 `collect:search` 验证目标地区/行业确实返回相关结果；需要长期跟踪再写入 `targets`。
4. 启动 `collect:worker`，在发布新文章后再次核对自动发现和去重计数。
5. 按 `docs/collection-validation.md` 记录证据；没有真实凭证或真实来源结果时，不把模拟测试当作验收通过。
