# 采集验收记录

日期：2026-11-24（Asia/Shanghai）。本次覆盖多来源发现、文章采集、地区+行业定向检索、时效分级、跨来源去重，以及新增的通用来源注册表、健康度、退避和增量请求。仍不是职位自动发布验收。

## 已通过

`node tests/collection.test.js`：16项通过。覆盖目标配置校验与查询展开、相关度权重与低相关判定、ISO/RFC822/中文日期解析、未来日期拒绝、页面发布日期在清理脚本前提取、正文归一化hash、来源后缀与年份的标题去重、配置targets加载、Sitemap与JSON API解析、inbox游标与非法行。

`node tests/collection.integration.test.js`：连接独立PostgreSQL 16.16随机schema，9组通过。

第一组使用构造的搜索、WeRSS和网页响应验证完整采集链路、URL去重、正文更新、证据关系、运行锁、公众号精确匹配、搜索候选和跨域feed拒绝。

第二组使用构造的搜索响应验证定向检索：
- 4条目标查询共13次命中，保存/刷新10次，去重后unique为2，duplicate为8，低相关filtered为3；
- fresh为1、stale为1、unknown为0；旧公告的published_at正确落库；
- 就业网与公众号两个不同URL的同一篇公告只算一条unique，后一篇duplicate_of指向最早一篇；
- 重复运行目标命中仍为4行，count/unique与首次运行一致；
- 未配置搜索密钥时目标报告blocked且错误码为SEARCH_NOT_CONFIGURED。

第三组验证通用来源注册表：
- `collection_sources` 正确保存kind、interval、last_status、last_success_at、next_run_at；
- 成功运行写入 `collection_source_runs`，失败运行累计fail_count并按指数退避；
- 配置删除来源后只把 `enabled` 置false，不删除来源和历史；
- 第二次请求带ETag时返回304，报告notModified且不新增文章；
- `onlyDue` 过滤在未到期时返回空报告，把next_run_at改到过去后只运行到期来源；
- `onlyTypes` 只运行指定类型，其他配置来源保持启用。

第四组验证发现队列：
- 搜索候选写入 `collection_candidates`，`approve` 后转为手工 `web` 来源，`reject` 后标记拒绝；
- 手工来源不因配置文件删除而停用，能被 `activeSources` 读取并由 `collect` 实际抓取。

第五组验证 Sitemap 和 JSON API 连接器：
- Sitemap 只抓取招聘相关 URL，跳过新闻 URL，来源状态为ok；
- JSON API 按 itemsPath/字段映射解析，相对URL规范化，内联正文直接入库，不需要回源；
- API 文章 `freshness=fresh`，Sitemap 无日期文章为 `unknown`，报告计数正确；
- 两个来源都写入注册表并通过健康检查。

第六组验证 JSON API 分页：
- `maxPages=1` 时第一轮抓第1页并把 `cursor.page` 推进到2；
- 第二轮从第2页继续并推进到3；
- 第三页为空时重置游标，文章不重复插入；
- 切换为 cursor 模式后，第一轮保存 `{cursor:'c2'}`，第二轮消费 `c2` 并重置为空。

第七组验证邮件/IM 入站：
- JSONL 中内联正文直接入库，缺少正文的条目回源抓取；
- 游标按文件行数推进，第二轮不重复处理；
- 非法行只记 `INVALID_INBOX_LINE`，不阻塞后续行。

第八组验证 POST JSON API：
- 请求体带 `is_graduates` 和 `bodyPageField` 分页参数；
- `urlTemplate`/`titleTemplate` 从记录字段生成 URL 和标题；
- 游标推进到下一页。

第九组验证 Sitemap 游标：
- `maxLinks=1` 时第一轮只抓第一个 URL，游标保存 `sitemapAfter`；
- 第二轮从下一个 URL 继续并重置游标；
- 两轮共抓 2 篇，不重复。

CLI实测（独立数据库）：`collect:sources` 可读取空注册表，退出0；`collect:candidates` 列出待审候选，`--approve https://cli.example/job/1` 返回 `web:https://cli.example/` 并在 `collect:sources` 中显示为 `managed_by=manual`；`collect:search` 缺地区/行业时输出TARGET_REQUIRED、退出1，`--days 0`输出INVALID_TARGET_DAYS、退出1，未配置搜索密钥时目标报告blocked、退出2。

真实网络请求（2026-11-22）：使用完整network/collect/store链路连接独立测试schema，读取交大官方历史公众号介绍页面。robots检查及正文取得成功，保存1篇，正文338字符。该页面用于验证公开网页连接和名称证据，不作为当前校招职位。正文只保存在临时 schema 的 `collection_articles.body`，测试结束删除 schema，不写结果文件。

WeRSS 部署（2026-11-24）：WSL Docker Engine 29.1.3 + Compose 2.40.3，容器 `we-mp-rss` 运行在 `127.0.0.1:8001`；微信扫码登录成功，三个公众号精确订阅，AK/SK 认证返回3个订阅。文章列表接口被微信以 `200013 frequency control` 限流，`articles` 仍为0，尚未取得真实文章。详细状态见[部署进度](collection-progress.md)。

网页来源实跑（2026-11-25）：把三个公众号来源标记 `enabled:false` 封存后，用 `web` 来源运行采集器。中国公共招聘网列表页保存6条招聘链接，高校人才网保存4条公告；两个列表页都设置 `listPage:true`，入口页本身不再当作文章入库。高校人才网部分详情链接被 robots 拒绝，是站点规则，不绕过。搜索仍因未配置 `BRAVE_SEARCH_API_KEY` 报告 blocked。

国聘 API 实跑（2026-11-25）：`https://gp-api.iguopin.com/api/jobs/v1/list` 用 POST `{is_graduates:true,page_size:20}` 请求，两页共 40 条校园招聘记录；15 条有 `contents` 的直接入库，5 条正文为空且回源详情页返回 `CONTENT_UNAVAILABLE`，其余因 `maxArticles` 上限未继续。游标推进到第3页，来源状态 partial。该接口返回岗位名、公司、学历、行业和起止时间，当前文章表只保存标题、正文和链接，岗位截止时间尚未结构化。

高校就业网（2026-12-15）：公众号方法冻结后新增 `campus` 来源，并通过 `config/campus-sites/*.json` 的五校模板和通用模板执行器下载公开接口。`npm run test:collection` 通过 29 项（16 项既有采集测试 + 13 项高校/模板测试），覆盖五校模板请求、鉴权、日期窗口、分页、详情正文、人大外部链接过滤与 hash 路由、配置校验、微信冻结状态、有序增量的“确认后续 3 个”分支，以及用临时 `demo.json` 接入新学校的路径。`npm run test:campus:integration` 通过 1 项数据库增量测试：第一次 2 篇入库，第二次新增 0 篇、`skippedExisting: 2`，详情请求次数不增加，正文和证据保留在 PostgreSQL，来源证据索引存在。真实网络实跑使用独立测试 schema（30 天窗口）：入库 372 条、去重后 302 条，正文全部非空且合计 700,452 字符，全部为 `fresh`；复旦 193、上海交大 1、浙大 10、南大 163、人大 5。整体状态为 `partial`：交大匿名接口从约第 6 页起要求登录，按 `PAGE_LIMIT_REACHED` 报告；部分条目只有外链、空正文或需登录，按 `CONTENT_UNAVAILABLE` 跳过。方法与限制见[高校就业网采集](campus-collection.md)。

正文与数据库持久化（2026-12-15）：采集结果不再写 JSON/CSV 快照，`docs/` 下原有实采 JSON/CSV 已删除。正文只保存在 `collection_articles.body`（text）并随来源证据保存；`test:campus:live` 在临时 schema 断言 372 条正文全部非空、合计 700,452 字符后删除 schema，不生成结果文件。需要查看正文使用 `collect:articles --content`。

高校采集增量（2026-12-15）：通过正式 `server/collection/cli.js campus` 在隔离 schema 运行复旦“公示公告”两次，第一次入库 14 条，第二次从第一页命中已入库文章，确认后续 3 个候选也已入库后停止，`skippedExisting: 4`、`incrementalStopped: true`、只读取 1 页；文章数与证据数保持 14，来源运行记录为 2 条，未重复请求详情。单元测试额外验证了“连续命中 4 个才停止”和“后面 3 个并非全部已入库时继续扫描”两种分支。另用临时配置验证数据库 `collection_articles` 中正文完整、来源证据索引 `collection_evidence_source` 已建立。

## 未通过/外部条件待满足

公众号文章：登录、订阅和凭证已完成，但微信 `appmsg` 列表接口返回 `200013`。添加三个公众号时并发触发首轮抓取，短时间请求过多；新注册个人公众号也可能存在权限限制。需要冷却后串行重试，或改用微信读书模式/认证公众号。

广泛搜索与定向检索：未提供 `BRAVE_SEARCH_API_KEY`。查询生成、分页、相关度过滤、目标入库和去重由模拟响应验证，尚未取得真实搜索API的地区/行业命中证据。

常驻调度：worker 已改为启动时完整跑一轮，之后每30秒检查 `collection_sources.next_run_at`，只运行到期来源；搜索发现作为 `search:discovery` 来源单独按间隔运行。未注册开机任务，也未等待跨日实测。

高校采集的 Windows 每日任务注册：`deploy/collection/register-campus-task.ps1` 已通过 PowerShell 语法和 WhatIf 路径的配置检查，但当前 DSH 沙箱调用 `New-ScheduledTaskAction` 返回拒绝访问，未实际注册。可使用已有的 `collect:worker` 常驻，或在有任务计划程序权限的普通 PowerShell 会话中注册。

近似去重阈值（标题相似度0.9、正文前1200字5-gram相似度0.55、45天窗口）目前只有构造样本，需用真实重复语料校准误判和漏判。

本次未重跑前端构建：当前沙箱禁止esbuild启动子进程（spawn EPERM），前端代码未改动；上一次构建通过不能替代本次结果。后端/采集代码不参与Vite打包。

## 复跑命令

采集测试脚本现在使用 `--test-isolation=none`，可在当前沙箱内直接运行；若手工使用其他 Node 测试命令并遇到spawn EPERM，可改用：

```powershell
npm run test:collection
$env:TEST_DATABASE_URL='postgresql://测试账号:密码@主机:端口/独立测试库'
npm run test:collection:integration
npm run test:campus:integration
node tests/collection.live.js
npm run test:campus:live
```

integration只使用随机schema，结束删除；collection:live和campus:live也使用临时schema，结束后删除，不写JSON/CSV结果文件。campus:integration和campus:live都需要独立测试库，不能指向保存个人记录的库；campus:integration不访问外网。

## 参考核验

已读取上游WeRSS的apis/mps.py、apis/rss.py、web.py，发现README中的/api/feeds示例与实际路由不一致，因此改用实例OpenAPI确认。源码和官方搜索API文档链接见[运行说明](collection.md)。交大就业暂按上海交通大学账号，学校官方介绍支持这一名称解释；实际订阅主体仍需扫码后核对。通用采集层设计见[通用校招信息采集方案](collection-general.md)，方案与阈值说明见[校招信息归集方案](collection-scheme.md)。
