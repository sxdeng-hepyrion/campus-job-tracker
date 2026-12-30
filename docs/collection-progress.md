# WeRSS 公众号采集进度（已冻结）

更新时间：2026-12-14（Asia/Shanghai）。

当前状态：公众号采集方法已正式冻结，不再探索、不再自动重试。`config/collection.json` 中三个公众号来源均为 `enabled:false` 并标记 `frozen:true`，默认搜索查询中已移除 `site:mp.weixin.qq.com`；当前工作转向高校就业网 `campus` 来源。

历史情况：WeRSS 曾在 WSL 的 Docker 中运行，微信公众平台登录、三个公众号订阅和 AK/SK 均已配置；文章列表拉取被微信以 `200013 frequency control` 限流，尚未取得任何文章，`articles` 表和 RSS feed 都为空。2026-11-25 曾先把公众号来源 `enabled:false` 封存；2026-12-14 按任务要求将整个方法冻结。WeRSS 容器不再作为当前流程的一部分，也不应继续触发更新。

## 已完成

1. WSL Docker
   - WSL 的 Ubuntu（apt 源为 noble）内安装 Docker Engine 29.1.3 和 Docker Compose 2.40.3。
   - `systemctl is-active docker` 为 active，`systemctl is-enabled docker` 为 enabled。
   - 当前用户已加入 `docker` 组，`docker version` 可直接使用，不需要 `sudo`。

2. WeRSS 容器
   - 直连 `ghcr.io` 拉取长时间无进展；`docker.1ms.run` 镜像出现 `magic number mismatch`；最终使用南京大学 GHCR 镜像 `ghcr.nju.edu.cn/rachelos/we-mp-rss:latest` 拉取成功，digest 为 `sha256:af771f21b3f7958a5dea16911fba050a6d7b92eac2fb2499c467c1b11f07ef34`。
   - 容器名 `we-mp-rss`，`--restart unless-stopped`，端口映射 `127.0.0.1:8001:8001`，数据卷 `werss-data:/app/data`。
   - 环境变量：`TZ=Asia/Shanghai`、`ENABLE_JOB=True`、`RSS_PAGE_SIZE=100`、`GATHER.MODEL=api`、`GATHER.CONTENT=True`。
   - `http://127.0.0.1:8001` 从 Windows 可访问，`/api/openapi.json` 返回 200。

3. 微信登录
   - 微信公众平台注册页现在把“订阅号”显示为“公众号”，个人主体选“公众号”，不选“服务号”。
   - 最初扫码提示“没有可登录账号”，原因是扫码微信名下没有公众号；注册个人公众号后重新扫码成功。
   - `/api/v1/wx/auth/qr/status` 返回 `login_status: true`。

4. 公众号订阅
   - 通过 WeRSS 的 `searchbiz` 搜索并按昵称精确匹配，三个订阅均为 status=1：

| 公众号 | WeRSS feed ID |
| --- | --- |
| 贵州人才博览会 | `MP_WXS_3093374303` |
| 交大就业 | `MP_WXS_3087063319` |
| 国资小新 | `MP_WXS_2390216734` |

5. AK/SK 与采集配置
   - 在 WeRSS 创建名为 `campus-collection` 的 Access Key，权限包含 `article:read`、`article:sync`。
   - 已把 `WERSS_BASE_URL`、`WERSS_ACCESS_KEY`、`WERSS_SECRET_KEY` 写入项目根目录 `.env`；该文件被 `.gitignore` 忽略，未提交。
   - 用 `Authorization: AK-SK ...` 调用 `/api/v1/wx/mps` 返回 `total=3`，AK 认证有效。
   - WeRSS 管理页默认账号为 `admin`，默认密码仍为初始值，只在 `127.0.0.1` 暴露，后续应修改。

6. 仓库内已完成的相关改动
   - 新增 `npm run collect:wechat`，只运行配置中的公众号来源，跳过网页、RSS、搜索和目标检索。
   - 采集方案、运行说明、验收记录和 Docker 启动脚本已存在：`docs/collection-scheme.md`、`docs/collection.md`、`docs/collection-validation.md`、`deploy/collection/start.ps1`。
   - 本次部署走 WSL Docker，`start.ps1` 是 Windows Docker Desktop 路径，未使用。

## 当前问题

触发 `/api/v1/wx/mps/update/MP_WXS_3093374303` 时返回：

```text
code: 0
message: success
data.total: 0
```

但 WeRSS 容器日志显示：

```text
采集模式:api
第1页开始爬取
频率限制, 第1次重试...
频率限制, 第2次重试...
```

直接查询容器内 SQLite：

```text
articles 总数 = 0
```

RSS `http://127.0.0.1:8001/feed/MP_WXS_3093374303.xml` 只有 channel，没有 item。

判断：微信公众平台的 `appmsg` 列表接口返回 `ret=200013`。添加三个公众号时，WeRSS 同时启动了三个首轮抓取任务，加上连续手动 update，短时间请求过多，被微信按账号限流。新注册的个人公众号更容易触发；也不排除个人未认证公众号没有批量拉取其他公众号图文的权限。

## 历史待办（已冻结，不再执行）

1. 先等待 30 至 60 分钟，期间不要触发 `update`，避免延长限流窗口。
2. 冷却后只对“贵州人才博览会”请求一次，取第 1 页少量条数；成功后再逐个拉另外两个，保持串行。
3. 如果仍然返回 `200013`，按新注册个人公众号权限不足处理：
   - 改用微信读书模式：`GATHER.MODEL=weread_mp`，提供 `weread.qq.com` 的 Cookie 并设置 `WEREAD_COOKIE`；该模式只能取每个号最新一篇，不能回补历史。
   - 或使用已认证/企业主体的公众号重新扫码。
   - 或人工提供原文链接，直接抓正文和发布时间。
4. 取得文章后，先核对 RSS item 的标题、链接和发布日期是否落在最近 2 天内，再决定是否灌入项目数据库。
5. 项目采集器还需要 PostgreSQL：当前本机没有运行中的 PostgreSQL，`DATABASE_URL` 未配置，所以 `npm run collect:wechat` 还没有执行。若只做这 2 天的内容测试，可以先直接读 WeRSS RSS，不必先建库。

## 安全与清理

- 不要提交 `.env`、`werss-data` 卷、`wx.lic`、微信 Cookie 或 AK/SK。
- WeRSS 只监听 `127.0.0.1:8001`，不要直接暴露到公网；管理页默认密码需要修改。
- 当前镜像使用 `latest` 标签，实测通过后应固定到 digest。
- 第一次创建 AK 时脚本误用了 `access_key/secret_key` 字段，实际返回字段为 `key/secret`；第一次生成的 AK 仍处于启用状态，可在 WeRSS 管理页停用，`.env` 使用的是第二次生成的 AK。

## 复跑命令

```bash
docker ps --filter name=we-mp-rss
docker logs --tail 80 we-mp-rss
```

```powershell
$cfg=@{}; Get-Content .env | ForEach-Object { if ($_ -match '^([^=]+)=(.*)$') { $cfg[$matches[1]]=$matches[2] } }
$h=@{Authorization="AK-SK $($cfg['WERSS_ACCESS_KEY']):$($cfg['WERSS_SECRET_KEY'])"}
Invoke-RestMethod 'http://127.0.0.1:8001/api/v1/wx/mps?limit=10' -Headers $h
Invoke-RestMethod 'http://127.0.0.1:8001/api/v1/wx/mps/update/MP_WXS_3093374303' -Headers $h
Invoke-WebRequest 'http://127.0.0.1:8001/feed/MP_WXS_3093374303.xml' -UseBasicParsing
```
