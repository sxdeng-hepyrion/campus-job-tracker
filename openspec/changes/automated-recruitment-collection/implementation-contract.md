> 2026-12-30 更新：公众号/WeRSS 与邮件/IM 入站通道已从代码、配置和部署中移除，本文中与这两类通道相关的设计/任务仅作历史记录。

# 数据约定
配置version=1，schedule为北京时间HH:mm。sources支持wechat(name)、web(url)、rss(url)。limits限制maxArticles/maxLinks/maxBytes/requestDelayMs/timeoutMs；search含enabled/queries/pages/count/freshness，支持{year}/{cohort}替换。

targets为可选数组，最多20项。每项含region、industry（至少一项非空，各不超过40字）、可选keywords（最多10个，每个不超过20字）、可选queries（最多10条，覆盖默认查询）、可选freshness（pd/pw/pm/py）、可选freshnessDays（1至90，默认30）、可选minRelevance（0至5，默认2）。目标ID为`region|industry`，仅填一项时不带多余分隔符。

collection_runs保存运行与分来源报告；collection_articles按URL唯一，含标题、正文、正文hash、去重hash、分类、发布日期、duplicate_of、首次发现和最近成功核验；collection_evidence保存来源/查询与文章关系；collection_candidates保存搜索发现域名与证据，状态pending；collection_targets保存目标定义（含freshness_days），collection_target_articles按(target_id,article_id)保存查询、相关度和首次/最近命中时间。

报告字段：source为`target:<id>`时含status/count/discovered/unique/duplicate/filtered/fresh/stale/unknown/errors。count为本轮保存或刷新的命中数，unique为去重后的根文章数，filtered为相关度不足而丢弃数。

WeRSS使用管理员环境变量配置，RSS必须同源。BRAVE_SEARCH_API_KEY未配置报告blocked，不能当零条成功。采集命令仅供运维运行，不增加公共写入API。所有采集内容为候选，不写jobs和个人数据。CLI新增`search --region --industry [--keywords] [--days]`与`targets`；地区或行业至少给一个。
