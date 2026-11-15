# 校招求职网站实施说明

## 从这里开始

本仓库交付中文校招网站。用户能浏览职位、前往招聘原站、自行记录投递和后续进度，并获得可静音或隐藏的站内桌宠反馈。个人进度由真实服务端和 PostgreSQL 保存，同一账号换设备后可继续使用。参考图为仓库根目录的微信截图。

开始前依次阅读下面的文件。

1. [提案与范围](openspec/changes/campus-job-tracker/proposal.md)
2. [产品和后端设计](openspec/changes/campus-job-tracker/design.md)与 [接口及数据约定](openspec/changes/campus-job-tracker/implementation-contract.md)
3. [职位](openspec/changes/campus-job-tracker/specs/campus-job-board/spec.md)、[进度](openspec/changes/campus-job-tracker/specs/application-progress/spec.md)、[桌宠](openspec/changes/campus-job-tracker/specs/companion-care/spec.md)、[后端](openspec/changes/campus-job-tracker/specs/career-backend/spec.md)四份规格
4. [实施清单](openspec/changes/campus-job-tracker/tasks.md)与[验收脚本](openspec/changes/campus-job-tracker/acceptance.md)

本文件定义施工和交付规则，规格定义用户可见行为，接口约定细化字段和边界。若两份文件对同一行为确实冲突，引用对应条款和具体复现场景，继续可独立完成的任务。不得靠修改规格或删减测试使已有实现通过。

## 实现顺序

- 先把空库启动、迁移、演示数据、健康检查跑通。框架可自选。没有既有代码时，默认用 TypeScript 全栈单体和 PostgreSQL，采用成熟库处理数据库和认证。
- 再做第一条完整链路。游客打开职位详情，登录后回到该岗位，确认投递，浏览器刷新后从数据库读回。同一账号第二个浏览器会话能看到同一记录。
- 接着完成筛选、手动记录、编辑、阶段历史和删除，再接桌宠与设置。桌宠不能先于投递保存成功给反馈。
- 最后按验收脚本逐步复跑。提交实际命令、场景结果、桌面与窄屏截图以及未通过事项。每个任务只在有可复查证据后勾选。

## 必须守住的边界

- 招聘状态与个人进度各自维护。打开原站、浏览详情、岗位截止均不写入个人记录。职位 ID 与投递 ID 分开使用。
- 一切个人接口从会话确定账号。服务端负责筛选、唯一性、版本冲突、截止和提醒判定。浏览器仅保存展示所需的临时状态。任何 UI 成功状态必须由成功响应驱动。
- 演示数据经显式命令导入，UI 始终显示「演示」。正式岗位使用可重复执行的批量导入。实现时不得从参考图编造真实岗位状态或硬写职位总数。
- 保持独立站点品牌。核心界面为机会页、详情和进度页。页面须包含加载、空、错误和正常状态。窄屏桌宠不能覆盖投递、保存或关闭按钮。
- 交付仓库内可运行的完整前后端、环境变量示例、锁文件、迁移和种子脚本、启动及测试说明。秘密值和真实求职记录留在仓库外。给出部署前仍需确定的真实职位源、邮箱验证和找回密码事项。
