> 2026-12-30 更新：公众号/WeRSS 与邮件/IM 入站通道已从代码、配置和部署中移除，本文中与这两类通道相关的设计/任务仅作历史记录。

## Context
承接原设计单列的自动采集需求。已有岗位导入可用于后续核验发布，但文章不等同于岗位。

## Decisions
- 采集作为独立Node进程，共用PostgreSQL，不读取或修改个人投递。配置进入仓库，凭证放环境变量，WeRSS登录数据通过Docker命名卷保存。
- WeRSS按名称精确匹配三个已授权订阅，缺失和同名歧义报告blocked，不猜测微信身份。交大就业先按上海交通大学解释，实际身份仍须订阅后核对。
- 支持配置网页入口、RSS，以及Brave Web Search API查询。查询按当年/次年、届别、校招、春招、补录、官网、高校和公众号主题扩展。搜索不限种子域名；新域名保存pending候选，不自动成为可信发布源。
- WeRSS通过OpenAPI确认公众号列表路由，调用更新接口检查业务成功，再按核对过的/feed/{id}.xml路由读取文章；可配置同源feed覆盖，禁止跨域feed。配置内部WeRSS为可信服务例外。
- 公网请求验证DNS公网地址并固定解析结果；有限超时、体积、重定向、域名间隔，遵循robots.txt；不可访问或规则读取失败明确记录。不执行网页脚本；JS壳、验证码、附件等留待处理。
- URL去重保留业务参数及微信身份参数；保存正文、内容hash、来源关系、查询、首次发现和最后成功核验。失败不删除旧正文、不刷新成功时间、不关闭岗位。
- 去重分三层：URL规范化唯一键；正文去空白和标点后hash，完全相同即重复；标题字符bigram相似度不低于0.9且标题长度足够时判为近似重复。只与最近45天文章比较，避免全表扫描。重复文章保留独立URL和来源证据，用duplicate_of指向最早一篇；报告和结果按根文章合并计数。
- 定向检索目标由地区和行业组成，至少一项非空，ID为两者拼接。查询由内置模板生成，目标可覆盖queries；每个目标默认4条查询。命中必须包含地区或行业词，相关度0至5，低于minRelevance（默认2）只计数不保存，避免把搜索噪声写入库。
- 时效性以原文发布日期为准，从RSS字段、meta、time标签和JSON-LD提取；缺失记unknown，不用抓取时间冒充发布日期。搜索freshness限制引擎时间窗，freshnessDays（默认30）决定fresh/stale标记；unknown不当作fresh，保留供人工判断。
- 定向结果单独存collection_targets和collection_target_articles，重复运行按(target_id,article_id)更新last_seen_at，不重复计数。目标报告区分discovered、stored、unique、duplicate、filtered、fresh、stale、unknown。
- 定向检索只使用搜索API和公开网页，不绕过登录、验证码或平台反爬；只配置允许抓取的入口。目标配置不写jobs，不改变职位发布流程。
- PostgreSQL advisory lock阻止多进程重叠；来源失败互相隔离。报告区分ok/partial/blocked/failed，成功零条与未成功检查严格区分。
- 常驻进程按Asia/Shanghai每日HH:mm检查，启动补跑当天到时但尚无成功运行的任务。单次失败当日不无限重试，手工run可重试。
- 文章分类仅初筛校招/招聘活动/其他招聘/未知，不凭摘要、发布日期或模型猜测截止和公司，不写jobs。后续字段证据核验与自动发布是下一阶段。

## Runtime contract
collect:run单次；collect:worker常驻；collect:report查看最近报告；collect:articles查看文章；collect:search按地区/行业立即检索并打印目标结果；collect:targets列出已保存目标及命中数。配置文件通过COLLECTION_CONFIG覆盖。WeRSS地址和密钥、Brave密钥均来自环境变量。部分失败退出2，启动失败退出1，全成功退出0。日志不暴露凭证或外部错误正文。
