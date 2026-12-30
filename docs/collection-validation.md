# 采集验收记录

更新日期：2026-12-30（Asia/Shanghai）。覆盖多来源发现、文章采集、地区+行业定向检索、时效分级、跨来源去重、来源注册表/健康度/退避，以及高校就业网增量采集。不是职位自动发布验收。2026-12-30 起公众号/WeRSS 与邮件/IM 入站通道已从代码、配置和部署中移除。

## 自动测试

- `npm run test:collection`：27 项通过（`tests/collection.test.js` 14 项 + `tests/campus.test.js` 13 项）。覆盖 URL 规范化、RSS/Atom 与 HTML 解析、公网地址校验、robots/大小/超时/跨域保护、配置校验、目标检索查询生成与相关度、日期解析与 freshness、近似去重、Sitemap 与 JSON API 解析、五校 campus 模板请求/鉴权/日期窗口/分页/详情正文、人大外部链接过滤与 hash 路由、有序增量的“确认后续 3 个”分支，以及用临时 `demo.json` 接入新学校的路径。
- `npm run test:collection:integration`（需要独立 `TEST_DATABASE_URL`）：8 组随机 schema 用例通过。覆盖 PostgreSQL 持久化与正文更新、运行锁、搜索发现候选、定向检索的新鲜度/去重、来源注册表健康度与退避、配置来源移除、候选审核转正、Sitemap/API 解析与游标推进、JSON API GET/POST 分页与模板。
- `npm run test:campus:integration`（需要独立测试库）：数据库增量测试通过（首次 2 篇入库，第二次新增 0 篇、`skippedExisting: 2`、详情请求数不增加）。
- `npm run test:extraction`：抽取与展示测试 28 项通过，说明见[抽取流程](recruitment-extraction.md)。

## 真实运行记录

- 网页来源实跑（2026-11-25）：中国公共招聘网列表页保存 6 条招聘链接，高校人才网保存 4 条公告；两个列表页都设置 `listPage:true`，入口页本身不当作文章入库。高校人才网部分详情链接被 robots 拒绝，是站点规则，不绕过。未配置 `BRAVE_SEARCH_API_KEY` 时搜索报告 blocked。
- 国聘 API 实跑（2026-11-25）：`https://gp-api.iguopin.com/api/jobs/v1/list` 用 POST `{is_graduates:true,page_size:20}` 请求，两页共 40 条校园招聘记录；15 条有 `contents` 的直接入库，5 条正文为空且回源详情页返回 `CONTENT_UNAVAILABLE`，其余因 `maxArticles` 上限未继续。游标推进到第 3 页，来源状态 partial。
- 高校就业网（2026-12-15）：五校模板和通用模板执行器下载公开接口；真实网络实跑使用独立测试 schema（30 天窗口），入库 372 条、去重后 302 条，正文全部非空且合计 700,452 字符，全部为 `fresh`；复旦 193、上海交大 1、浙大 10、南大 163、人大 5。整体状态为 `partial`：交大匿名接口从约第 6 页起要求登录，按 `PAGE_LIMIT_REACHED` 报告；部分条目只有外链、空正文或需登录，按 `CONTENT_UNAVAILABLE` 跳过。方法和限制见[高校就业网采集](campus-collection.md)。
- 高校采集增量（2026-12-15）：通过 `server/collection/cli.js campus` 在隔离 schema 运行复旦“公示公告”两次，第一次入库 14 条，第二次从第一页命中已入库文章并确认后续候选也已入库后停止，`skippedExisting: 4`、`incrementalStopped: true`、只读取 1 页；文章数与证据数保持 14，未重复请求详情。
- 正文只保存在 `collection_articles.body` 并随来源证据保存，不写 JSON/CSV 快照；需要查看正文使用 `collect:articles --content`。

## 未通过/外部条件待满足

- 广泛搜索与定向检索：未提供 `BRAVE_SEARCH_API_KEY`。查询生成、分页、相关度过滤、目标入库和去重由模拟响应验证，尚未取得真实搜索 API 的地区/行业命中证据。
- 常驻调度：worker 启动时完整跑一轮，之后每 30 秒检查 `collection_sources.next_run_at`，只运行到期来源；未注册开机任务，也未等待跨日实测。
- 高校采集的 Windows 每日任务注册：`deploy/collection/register-campus-task.ps1` 已通过 PowerShell 语法和 WhatIf 路径的配置检查，但当前 DSH 沙箱调用 `New-ScheduledTaskAction` 返回拒绝访问，未实际注册。可使用 `collect:worker` 常驻，或在有任务计划程序权限的普通 PowerShell 会话中注册。
- 近似去重阈值（标题相似度 0.9、正文前 1200 字 5-gram 相似度 0.55、45 天窗口）目前只有构造样本，需用真实重复语料校准误判和漏判。
- 本次未重跑前端构建：当前沙箱禁止 esbuild 启动子进程（spawn EPERM），前端代码未改动；后端/采集代码不参与 Vite 打包。

## 复跑命令

```powershell
npm run test:collection
$env:TEST_DATABASE_URL='postgresql://测试账号:密码@主机:端口/独立测试库'
npm run test:collection:integration
npm run test:campus:integration
node tests/collection.live.js
npm run test:campus:live
```

integration 只使用随机 schema，结束删除；`collection.live` 和 `campus.live` 也使用临时 schema，结束后删除，不写 JSON/CSV 结果文件。`campus:integration` 和 `campus:live` 都需要独立测试库，不能指向保存个人记录的库；`campus:integration` 不访问外网。

## 参考

- 通用采集层设计见[通用校招信息采集方案](collection-general.md)，方案与阈值说明见[校招信息归集方案](collection-scheme.md)，运行方法见[自动归集说明](collection.md)。
- 搜索 API 文档：<https://api-dashboard.search.brave.com/documentation/services/web-search>；权限和额度以自己的账户为准。
