# 校招求职网站

在校招机会页筛选职位并打开招聘原站。实际投递后，可登录记录进度，或手动添加从其他渠道投递的岗位。进度随账号保存，网页桌宠根据已记录的事件提供可关闭的反馈。

## 本地启动

需要 Node.js 22.12 或更高版本、npm 和可连接的 PostgreSQL 实例。先创建独立的开发数据库和可在该数据库中创建表的登录角色。可在 PostgreSQL 管理工具里执行以下示例。示例密码只用于本地开发。

```sql
CREATE ROLE campus LOGIN PASSWORD 'campus_local';
CREATE DATABASE campus OWNER campus;
```

将 `.env.example` 复制为 `.env`，按实际数据库修改 `DATABASE_URL`，然后执行：

```sh
npm ci
npm run db:migrate
npm run db:seed
npm run dev:api
```

在另一个终端运行 `npm run dev`，打开终端显示的 Vite 地址，默认是 `http://localhost:5173`。如果更改前端地址，更新 `APP_ORIGIN`，开发 API 端口通过 `PORT` 配置，前端开发代理与其保持一致。

构建和启动单进程版本时，用 `npm run build` 和 `npm start`，浏览器直接访问服务端端口。将 `APP_ORIGIN` 设为用户实际访问的完整源，例如本地预览使用 `http://localhost:3000`。正式 HTTPS 环境设置 `NODE_ENV=production`，将 `APP_ORIGIN` 设置为实际 HTTPS 源。

## 职位导入和数据库运维

演示职位需要显式执行 `npm run db:seed`，界面上会标记为演示。真实职位通过 `npm run db:import -- <文件路径>` 导入。同一来源及来源记录 ID 可重复导入以更新岗位，同时保留原岗位 ID 和个人投递关联。批次校验失败会报告原因并回滚。

在升级前对目标库做备份。以下命令的连接串均替换为自己的库，恢复请选用单独的新建空库，验证成功后再切换应用连接。

```sh
pg_dump --format=custom --file=campus.dump "postgresql://USER@HOST/DB"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="postgresql://USER@HOST/RESTORE_DB" campus.dump
```

个人记录包含用户信息，备份文件与数据库连接配置应分别保存在受控位置。正式上线前需要确定真实职位源、邮箱验证和找回密码流程。

## 验收

使用独立测试数据库执行[联调验收脚本](openspec/changes/campus-job-tracker/acceptance.md)，其操作覆盖职位、用户会话、投递事务、桌宠和响应式布局。产品设计、接口字段和交付要求由[实施入口](AGENTS.md)链接。
