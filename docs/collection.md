# 自动归集运行说明

当前交付自动发现与文章采集。官网网页、RSS、公开 API 和高校就业网可接入；公众号采集方法自 2026-12-14 起冻结，不再探索。搜索查询可发现配置名单以外的文章和域名。采集内容保存在 collection_* 表中。字段抽取由独立的 LLM 单工作流完成，结果写入解析表 `recruitment_opportunities` 并生成只读展示快照，见[招聘信息结构化抽取：单工作流](recruitment-extraction.md)；尚未转换成面向公众的正式职位，来源核验、附件/OCR 解析和职位自动发布属于后续阶段。方案层面的来源、时效、去重和定向检索设计见[校招信息归集方案](collection-scheme.md)，通用采集层的注册表、增量、健康度和阶段见[通用校招信息采集方案](collection-general.md)，高校就业网的接口、范围和限制见[高校就业网采集](campus-collection.md)，本次 WeRSS 部署和阻塞点见[部署进度](collection-progress.md)。

## 公众号通道（已冻结）

按 2026-12-14 的决定，WeRSS 与微信公众号来源不再继续探索或重试。`config/collection.json` 中三个公众号来源均为 `enabled:false`，并额外标记 `frozen:true`；默认搜索查询已移除 `site:mp.weixin.qq.com`。以下 WeRSS 部署、扫码和 `collect:wechat` 内容仅作为历史记录保留，不应继续执行。历史数据在 `.dsh-tmp/wechat-mp`，该目录不进入版本库。

## 启动公众号服务

安装并启动Docker后，从仓库根目录执行：

```powershell
docker compose -f deploy/collection/compose.yaml up -d
docker compose -f deploy/collection/compose.yaml logs --tail 100
```

已安装 Docker Desktop 时也可以运行`powershell -ExecutionPolicy Bypass -File deploy/collection/start.ps1`，脚本会启动容器、等待8001就绪并打开管理界面；失败时打印最近日志。

打开 http://127.0.0.1:8001 ，按WeRSS界面完成管理员登录、修改初始密码和扫码授权，搜索并订阅贵州人才博览会、交大就业、国资小新。初始化需要配置来源，之后无需逐篇贴链接。界面若要求通过文章识别公众号，仅需为每个公众号初始化一次。交大就业暂指上海交通大学；须核对公众号主体，不能用西南交大等近似名称代替。

WeRSS使用Docker命名卷保存账号状态，不能把登录数据库提交到Git。试运行镜像为latest；实测成功后请用镜像digest固定版本。服务仅绑定本机；如部署到服务器，保持管理入口受控。扫码授权由账号持有人操作，过期需重新授权。

在WeRSS中创建具有公众号列表和刷新权限的Access Key，把AK/SK填写到项目.env，参考.env.example。密钥不应进入前端代码或日志。

```dotenv
WERSS_BASE_URL=http://127.0.0.1:8001
WERSS_ACCESS_KEY=填写本机生成的AK
WERSS_SECRET_KEY=填写本机生成的SK
BRAVE_SEARCH_API_KEY=填写自己的搜索API密钥
```

注意：上游README中的/api/feeds示例与当前源码不一致。连接器先读取/api/openapi.json，确认以/mps结束的列表路由，再请求精确名称。调用/mps/update/{mp_id}确认业务code为0，随后读取/feed/{id}.xml。更新失败不会把缓存当成本次成功。接口变化会明确失败，不静默返回空结果。源码核对见下方出处。

## 采集与查看

确认DATABASE_URL连接项目数据库，执行：

```powershell
npm ci
npm run collect:run
npm run collect:run -- --due
npm run collect:campus
npm run collect:wechat
npm run collect:report
npm run collect:articles
npm run collect:articles -- --content --source campus:fudan --days 30 --limit 10
npm run collect:sources
npm run collect:candidates
```

`npm run collect:wechat` 现在固定报 `WECHAT_FROZEN`、退出1；历史 connector 代码与 WeRSS 部署记录保留，但不再执行。`collect:run --due`只运行`next_run_at`已到期的来源，`collect:sources`查看来源注册表的间隔、下次运行和最近成功/失败状态。`collect:candidates`列出搜索发现的新域名；`collect:candidates -- --approve <文章URL>`把该URL所在域名加入手工来源（入口为域名根地址），`--reject <URL>`标记拒绝。

`collect:wechat` 的命令保留仅用于复现历史，当前配置不应再启用公众号来源。高校就业网使用 `npm run collect:campus`，只执行 `campus` 类型来源；五校模板位于 `config/campus-sites/`，由 `server/collection/campus/template.js` 执行。执行器每页批量查询 PostgreSQL 中已有文章 URL；列表按新到旧排序，命中已入库文章并确认后续 3 个候选也已入库后停止继续翻页和详情下载，新增学校只需增加模板 JSON 和来源配置。参数、字段、增量和定时方式见[高校就业网采集](campus-collection.md)。`collect:run --due`只运行`next_run_at`已到期的来源，`collect:sources`查看来源注册表的间隔、下次运行和最近成功/失败状态。`collect:candidates`列出搜索发现的新域名；`collect:candidates -- --approve <文章URL>`把该URL所在域名加入手工来源（入口为域名根地址），`--reject <URL>`标记拒绝。

采集命令会幂等建立自己的collection_*表；正常网站仍按原说明执行db:migrate。run退出0表示全部配置来源成功或被并发锁跳过，2表示部分未成功，1表示启动故障。report显示每个来源的状态、计数和错误；articles从数据库列出最近文章，可加`--content`读取正文，或加`--source campus:fudan --days 30 --limit 10`过滤。正文存collection_articles.body，证据关系存collection_evidence，新域名候选存collection_candidates。高校来源的`skippedExisting`统计本轮按数据库已有 URL 跳过的文章数。

采集报告中的count是本轮成功取得/核验的条目数，不是净新增岗位数。搜索的discovered是命中次数，重复域名和URL通过数据库唯一键保存。存在partial时要查看错误；不能据此判断当天没有新招聘。中断运行在下一次持锁运行时标记interrupted。

config顶层可选`freshnessDays`（1至365，默认30）：文章入库时按`published_at`计算`freshness`，窗口内为fresh、早于窗口为stale、无日期为unknown；来源报告给出三项计数，`collect:articles`输出每篇的标注。

每篇文章还保存published_at、dedup_hash和duplicate_of。正文完全相同，或标题近似且正文开头相似时，后一篇文章标为重复并指向最早一篇；重复不删除URL和来源证据，报告中的unique按根文章计数。published_at缺失时标记unknown，不当作fresh。去重阈值和时效规则见[校招信息归集方案](collection-scheme.md)。

配置中保留了三个已冻结的公众号来源；要添加官网或RSS，在config/collection.json的sources数组中增加：

```json
{ "type": "web", "url": "https://实际官网的招聘列表地址", "listPage": true, "urlPattern": "/招聘|/job/" }
```

说明：`listPage: true` 表示入口本身是列表页，不把入口页当文章入库，只跟随同域招聘链接；`urlPattern` 可选，用于限制链接路径。不加 `listPage` 时入口页也会作为一篇文章保存。`enabled: false` 可保留来源配置但停用，worker 和 `collect:run` 会跳过；公众号来源目前就是这样封存的。

```json
{ "type": "rss", "url": "https://实际来源提供的RSS地址" }
```

```json
{ "type": "sitemap", "url": "https://实际官网的sitemap.xml", "urlPattern": "招聘|校招|campus", "maxSitemaps": 3 }
```

```json
{ "type": "api", "url": "https://实际接口地址", "itemsPath": "data.items", "urlField": "link", "titleField": "name", "bodyField": "content", "publishedField": "publishedAt", "pagination": { "mode": "page", "pageParam": "page", "maxPages": 5 } }
```

```json
{ "type": "api", "url": "https://gp-api.iguopin.com/api/jobs/v1/list", "method": "POST", "body": { "is_graduates": true, "page_size": 20 }, "itemsPath": "data.list", "urlTemplate": "https://www.iguopin.com/job/detail?id={job_id}", "titleTemplate": "{job_name} - {company_name}", "bodyField": "contents", "pagination": { "mode": "page", "bodyPageField": "page", "maxPages": 2 } }
```

上面第二条是国聘公开岗位列表接口。`method`支持GET/POST，`body`为JSON请求体，`urlTemplate`/`titleTemplate`用`{字段名}`从每条记录取值；分页可放在query（`pageParam`）或body（`bodyPageField`），游标同理用`bodyCursorField`。

```json
{ "type": "inbox", "name": "email-forward", "dir": "data/collection-inbox/email", "intervalMinutes": 5 }
```

邮件/IM 不直接登录，由外部桥接把消息追加到`dir`下的`.jsonl`，每行一个`url`、`title`、`text`、`publishedAt`；采集器按行游标读取、按URL去重。字段和写入方式见[邮件/IM入站桥接](collection-inbox.md)。

Sitemap 默认只保留 URL 中含招聘/校招/校园/应届/宣讲/人才/job/career/zhaopin/campus 的页面，`urlPattern` 可覆盖；子 sitemap 默认最多 3 个且必须同源。Sitemap 用 `cursor.sitemapAfter` 分批推进，避免每轮重复抓前几条。API 源用`itemsPath`定位数组，字段名按实际接口改；`bodyField`有正文时直接入库，没有正文时按`urlField`回源抓取。两者都支持`intervalMinutes`和条件请求。API 分页支持`mode=page`（`pageParam`、`startPage`、`maxPages`、`bodyPageField`）和`mode=cursor`（`cursorParam`、`nextPath`、`bodyCursorField`），游标保存在`collection_sources.cursor`，每轮从上次位置继续，取空后重置。

上面是格式示例，需替换成真实URL。网页采集入口及同域招聘链接，最多maxLinks条；不执行JavaScript，PDF/Word/Excel附件暂报UNSUPPORTED_CONTENT，不能假装已经解析。RSS使用原文页面核验；授权WeRSS提供完整正文时可直接保存，摘要不足时访问原文。来源可加可选`intervalMinutes`（1至10080），默认RSS/网页1440分钟、公众号360分钟；到期时间写入`collection_sources.next_run_at`，用`collect:run --due`按到期来源运行。

## 广泛搜索

配置BRAVE_SEARCH_API_KEY后，查询覆盖企业官网校招、高校就业网、春招/补录、国企/央企/银行/事业单位等主题；公众号相关查询已随公众号通道冻结而移除。查询不限制种子域名，命中新域名自动保存为pending候选，并尝试采集文章，不需要人工逐条贴链接。

当前配置为10条查询、每条最多2页、每页10条，最多20次搜索API请求/轮；`maxArticles` 当前为1000篇，其他请求还有robots和正文开销。可在config/collection.json修改查询、页数、freshness及预算。{year}按北京时间当前年替换，{cohort}为次年；可增设具体届别、地区、行业查询。搜索索引可能漏收或延迟。更多查询需要按API费用与限额控制。

新域名是可追溯线索，不会自动成为可信发布源。来源验证后可添加到sources，持续定时跟踪。搜索结果摘要不直接充当招聘正文，采集内容不自动写jobs。

## 定向检索

按地区和行业检索，至少给出其中一项：

```powershell
npm run collect:search -- --region 贵州 --industry 大数据
npm run collect:search -- --region 贵州 --industry 大数据 --days 14 --min 3
npm run collect:search -- --region 贵州 --keywords 贵阳,贵安
npm run collect:targets
```

默认生成4条查询，可用`--query`重复覆盖。相关度低于`--min`（默认2）的结果只计入filtered，不保存文章；`--days`控制fresh/stale分界，`--freshness`控制搜索引擎时间窗（pd/pw/pm/py，默认pm）。报告区分discovered、count、unique、duplicate、filtered、fresh、stale、unknown。没有搜索密钥时目标报告blocked，退出码2。命令只写collection_*表，不改jobs和个人投递。需要每日跟踪的目标写入config/collection.json的targets数组；定向检索先于宽泛采集运行，与采集共享maxArticles预算。

## 常驻调度

```powershell
npm run collect:worker
```

worker启动时先跑一轮完整采集并同步来源注册表，之后每30秒查询`collection_sources`中`enabled AND next_run_at <= now()`的来源，只运行到期来源。每个来源的间隔由`intervalMinutes`决定：RSS/网页/高校就业网默认1440分钟、搜索发现默认1440分钟；公众号来源已禁用，不再参与调度。失败按指数退避，最长7天。单个来源失败不影响其他来源，数据库锁防止多个进程重叠。

config中的`schedule`仍保留用于兼容和手工每日任务，但worker不再等到固定时刻才执行。`npm run collect:run`手工跑全部来源，`npm run collect:run -- --due`只跑到期来源。Windows关机期间无法采集，重启后需要重新启动worker；服务器应由进程管理器负责开机启动和崩溃重启。

服务器可用systemd常驻，凭证放仓库外的EnvironmentFile：

```ini
[Unit]
Description=Campus recruitment collection worker
After=network-online.target postgresql.service

[Service]
WorkingDirectory=/srv/campus-job-tracker
EnvironmentFile=/etc/campus-collection.env
ExecStart=/usr/bin/npm run collect:worker
Restart=always
RestartSec=10
User=campus

[Install]
WantedBy=multi-user.target
```

Windows可在任务计划程序中创建“登录时运行”的任务：程序填`C:\Program Files\nodejs\node.exe`，参数填`--env-file-if-exists=.env server/collection/cli.js worker`，起始于仓库目录；或改为每天08:00运行`server/collection/cli.js run`。两种方式都依赖电脑开机，关机期间不会补采；数据库锁保证任务和手工run不会重叠。

## 验证

```powershell
npm run test:collection
# 设置独立测试数据库，不能使用保存个人数据的生产库
$env:TEST_DATABASE_URL='postgresql://测试账号:密码@主机:端口/独立测试库'
npm run test:collection:integration
npm run test:collection:live
```

integration使用随机schema和明确模拟的服务响应；collection:live发出真实请求，在临时schema中校验数据库结果，不写结果文件，结束删除测试schema；其公众号验证属于冻结前的历史流程。高校就业网的模板/单元测试用`npm run test:collection`，数据库增量集成测试用`npm run test:campus:integration`；`npm run test:campus:live`真实请求五校接口，只打印摘要并删除临时schema，不生成JSON/CSV结果文件。首次看见文章不证明每日更新已验证，还要等待发布新文章后再次检查。

## 出处与当前边界

- [WeRSS作者说明](https://github.com/rachelos/we-mp-rss/blob/main/README.zh-CN.md)：部署、扫码、定时与AK认证。
- [公众号管理源码](https://github.com/rachelos/we-mp-rss/blob/main/apis/mps.py)、[RSS路由源码](https://github.com/rachelos/we-mp-rss/blob/main/apis/rss.py)、[接口注册](https://github.com/rachelos/we-mp-rss/blob/main/web.py)：2026-11-18核对。
- [Brave Web Search官方文档](https://api-dashboard.search.brave.com/documentation/services/web-search)：请求地址、认证和freshness。API权限及额度以自己的账户为准。
- [上海交通大学官方账号介绍](https://tw.seiee.sjtu.edu.cn/seiee_mobile/info/6355.htm)：交大就业名称的历史身份证据；不是当前招聘公告。

结构化字段抽取已由 LLM 单工作流实现（见[抽取流程](recruitment-extraction.md)），当前尚未交付：JS页面渲染、附件和海报OCR、职位自动发布到正式 `jobs`、网页管理界面。高校就业网采集只在公开接口和匿名可见范围内工作，交大分页上限等限制见[高校就业网采集](campus-collection.md)。去重和定向检索已实现，但不能保证覆盖全部来源或零误判。后台存储的外部文本不能作为指令执行；后续展示须按纯文本或经过清理的内容处理。
