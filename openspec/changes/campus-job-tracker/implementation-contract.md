# 接口及数据约定

按 design.md 的 URL、状态码、会话和分页约定实现。本文件定义该设计使用的具体字段与默认行为。新增字段可以向后兼容，已有字段和错误语义需保持一致。实现仓库中提供实际请求示例和相应响应。

## 数据表示

| 对象 | JSON 字段 |
| --- | --- |
| 用户 | id, email |
| 职位 | id, company, title, cities（字符串数组）, industry, cohort, sourceName, sourceUrl（可空）, demo, startsAt（可空）, deadline（可空）, status, importedAt |
| 投递 | id, jobId（可空）, company, title, sourceUrl（可空）, note（可空）, appliedOn, stage, version, createdAt, updatedAt |
| 事件 | id, kind, fromStage（可空）, toStage, occurredAt |
| 桌宠资格 | id, kind, message |

职位 status 取 upcoming、open、closed、unknown。允许截止输入为日期或带偏移的时间戳，数据库及 API 保留原始精度。导入的长期开放需显式字段 longOpen，和有效截止互斥。已到有效截止优先判 closed，未来开始其次判 upcoming，其他按职位规格判定。精确时间已到截止即关闭。开始日期从北京时间当日 00:00 生效。

职位可包含 description，长度最多 2,000 字符。详情将说明作为纯文本显示，既有职位可以省略。

投递 stage 取 applied、assessment、interview、offer、rejected、withdrawn。从岗位确认投递时初始阶段为 applied。手动补录可传入已有阶段，省略时为 applied。version 从 1 起。事件 kind 为 created 或 stage_changed，创建时 fromStage 为 null。时间线按发生时间升序、同时间按稳定 ID 排序，字段编辑不会产生阶段事件。jobId 创建后不可变，关联岗位的公司和标题在创建时取岗位快照。手动记录可编辑公司和标题，两类记录均可编辑应用日期、备注和个人来源链接。无有效变更的编辑返回当前记录，版本和时间线保持原值。所有用户提交的文本按纯文本展示。

投递和事件均返回可空的 stageRound，assessment、interview 支持正整数轮次。POST 和 PATCH 可传入 stageRound；同阶段省略时保留，切换阶段省略时清空。旧记录未知轮次保持 null。同阶段轮次变化会追加事件，每笔事件保留 effectiveOn 和该次 stageRound。状态日期通过 stageOn 传入。

新增进展、纠错及移除接口采用[状态维护约定](status-editing.md)。详情历史按 effectiveOn 和递增 sequence 排序。纠错原位更新，基础资料编辑只同步实际投递起点，备注与链接编辑不创建阶段事件。旧 PATCH 接口继续接收阶段字段，新界面使用事件接口区分新增与纠错。

## 请求与响应

- 职位详情直接返回职位对象，列表返回 { items, total, openCount, facets }。facets 提供全量职位可用的 cities、industries、cohorts 数组。sort 接受 newest 和 deadline，默认 newest，page 从 1 起。deadline 同值按稳定 ID 排序，无截止排末尾。当前页超出范围返回空 items 和正确 total。用户修改筛选或排序时页面回到第一页。
- GET /applications 返回 { items, total, appliedCount }。total 为筛选后数量，appliedCount 为当前账号全部记录数量，按 updatedAt 降序、同值按 ID 排序。详情返回 { application, events }。POST 和 PATCH 返回 { application, care }，care 可为 null。已有同岗位记录返回其当前状态且 care 为 null。PUT /care/preferences 接收并返回 { mode }。
- 创建和编辑的幂等键由客户端按一次提交产生，临时失败后保留原键重试。服务端按账号、HTTP 方法和资源路径追踪请求键和规范化参数。同键同参核对在版本校验之前，已提交重试不得重复推进版本或回放关怀。记录已删除时旧请求重放返回 404。读取或写入个人数据的请求均检查会话。
- PATCH 的 version 为正整数。DELETE 的 If-Match 采用双引号包裹的版本号，例如 "2"。缺失或无法解析的输入返回 422。冲突 409 用 VERSION_CONFLICT 或 IDEMPOTENCY_CONFLICT。其他失败使用 UNAUTHENTICATED、NOT_FOUND、VALIDATION_ERROR、RATE_LIMITED、SERVICE_UNAVAILABLE，对应设计中的状态码。个人响应携带 Cache-Control: no-store。
- 服务端校验枚举、合法日历日期、字符串长度及链接。公司和职位修剪后各 1–120 字符，备注最多 2000 字符，链接最多 2048 字符且协议为 HTTP(S)。非法字段返回 422，并在 fields 标出字段名。校验练习和演示岗位使用独立数据库。

## 桌宠判定顺序

在成功写入事务内锁定账号桌宠状态。检查当前模式、重复事件和上次发放时间，再决定资格。距离上次发放恰好 24 小时可发放。显式投递、未通过和 Offer 分别映射到 applied、rejected、offer，等待映射到 waiting。被限频的显式事件不入待发队列。等待候选以北京时间日历日计算，进入进度页才触发检查，按规格挑选且每条记录一生最多领取一次。数据库提交后方可在响应中返回资格。客户端只显示本次响应的关怀，静音或隐藏后立即关闭当前气泡，并忽略仍在途的关怀响应。
