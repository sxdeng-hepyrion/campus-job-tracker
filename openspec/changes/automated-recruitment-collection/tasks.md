> 2026-12-30 更新：公众号/WeRSS 与邮件/IM 入站通道已从代码、配置和部署中移除，本文中与这两类通道相关的设计/任务仅作历史记录。

## 1. 文档
- [x] 1.1 明确多来源归集、广泛搜索及阶段边界。
## 2. 实施
- [x] 2.1 WeRSS部署、三个公众号配置和凭证样例。证据：deploy/collection/compose.yaml、config/collection.json、.env.example。
- [x] 2.2 网页/RSS/WeRSS/搜索连接器与请求边界。证据：单元测试8项、模拟服务连接器集成测试、真实网页请求；不代表公众号已实测。
- [x] 2.3 PostgreSQL存储、去重、证据、锁和报告。证据：独立PostgreSQL schema集成测试。
- [x] 2.4 每日调度、CLI和运行说明。证据：时区测试、运行锁测试、docs/collection.md。
## 3. 验证
- [x] 3.1 自动测试及数据库验证。证据：docs/collection-validation.md。
- [ ] 3.2 三个公众号真实自动发现新文章。
- [ ] 3.3 真实搜索发现名单外信息。
## 4. 定向检索与质量
- [x] 4.1 目标配置、查询生成、相关度与低相关过滤。证据：tests/collection.test.js目标与相关度用例。
- [x] 4.2 目标存储、重复运行upsert和分目标报告。证据：integration第二组用例、collection_targets/collection_target_articles。
- [x] 4.3 发布日期抽取与fresh/stale/unknown分级。证据：日期解析用例、集成报告fresh/stale/unknown。
- [x] 4.4 正文hash与标题近似去重、duplicate_of归并。证据：去重用例、集成不同URL同一公告归并。
- [x] 4.5 CLI search/targets与参数校验。证据：docs/collection-validation.md的CLI实测。
- [x] 4.6 单元、集成测试与方案文档。证据：docs/collection-scheme.md、docs/collection-validation.md。
