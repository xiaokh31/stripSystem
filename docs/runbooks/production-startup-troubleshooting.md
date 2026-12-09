# 生产主机启动失败排查（Windows 目标机 + Cloudflare Tunnel）

适用范围：本地 Docker 是唯一数据写入方，并通过 Cloudflare named tunnel 对外发布 `nginx:8080`
的生产主机。在新目标机首次部署、电脑重启、`git pull` 更新之后，只要出现"启动失败"，
尤其是看起来像数据库问题的情况，都先查本文。

一句话结论：**大部分"启动失败、像是数据库问题"都是用错了启动命令。**
详细的事故复盘见 [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md) 第 13.1 节；
本文是现场速查版，两者冲突时以那份 runbook 为准。

Linux 云主机（`bestar_*_cloud` 容器）不在本文范围（OCI 线路已于 2026-12-09 挂起，生产仍是本文的 Windows 主机）：云端只用 `scripts/cloud-production.sh`，
失败 code 对照和排查见 [cloud-host-operations.md](cloud-host-operations.md)；与本文同样结构的云端速查
（唯一启动命令、日志关键字、`P1000`、退出门禁）见 [cloud-oci-deployment.md](cloud-oci-deployment.md) 第 4 节。

## 0. 三条铁律

1. 生产主机只用第 1 节的那一套命令，不要用 `AGENTS.md` 或本地开发文档里的开发命令。
2. 不删除数据卷，不执行 `docker compose down -v`、`prisma migrate reset`、`prisma db push`，也不凭猜测重置数据库密码。
3. 不在终端截图、聊天、工单或运行记录中显示 `.env`、`DATABASE_URL`、Tunnel token、密码、Cookie、真实域名和内网 IP。

## 1. 唯一正确的生产命令

在仓库根目录打开 PowerShell（以下用 `C:\bestar-unloading` 举例，换成实际路径）。
每次打开新的 PowerShell 窗口，都要先定义一次参数：

```powershell
Set-Location C:\bestar-unloading
$bestarCompose = @(
  '--env-file', '.env',
  '-f', 'infra/docker/compose.local.yml',
  '-f', 'infra/docker/compose.public.yml',
  '-f', 'infra/docker/compose.cloudflare-tunnel.yml'
)
```

| 场景 | 命令 |
| --- | --- |
| 启动全部服务（首次部署或手动启动） | `docker compose @bestarCompose --profile public-tunnel up -d` |
| 查看状态 | `docker compose @bestarCompose --profile public-tunnel ps` |
| 停止服务（保留数据） | `docker compose @bestarCompose --profile public-tunnel stop` |
| 电脑重启后 | 一般不用操作，容器会随 Docker Desktop 自动恢复。先用 `ps` 检查；如果有服务不是 healthy，执行上面的 `up -d` |
| `git pull` 之后更新代码 | 先运行 `scripts\update-production.cmd -ValidateOnly`，再运行 `scripts\update-production.cmd -BusinessPaused` |

**错误命令（生产主机禁止使用）：**

```powershell
docker compose -f infra/docker/compose.local.yml up -d          # 本地开发命令
docker compose -f infra/docker/compose.local.yml up -d --build  # 同样错误
```

只指定 `compose.local.yml` 一个文件时，Docker Compose 以 `infra/docker/` 作为项目目录，
不会读取根目录的 `.env`，结果是：

- API 和 PostgreSQL 改用开发默认密码，连不上已有的生产数据卷，Prisma 报 `P1000`，API 循环重启；
- 界面或命令行只显示下游的 `dependency api failed to start`，看起来像数据库坏了；
- 缺少 public overlay，PostgreSQL 和 Redis 会重新暴露主机端口，形成安全风险。

## 2. 先找到第一条真实错误

`dependency ... failed to start` 只是下游摘要，真正的原因在 API 和 PostgreSQL 的日志里：

```powershell
docker ps -a --format "table {{.Names}}\t{{.Status}}"
docker logs --tail 100 bestar_api_local
docker logs --tail 50 bestar_postgres_local
```

日志中如果出现密码或连接串，发给别人之前要先打码。

## 3. 关键字对照表

| 日志或提示中的关键字 | 原因 | 处理 |
| --- | --- | --- |
| `P1000`、`password authentication failed for user` | API 使用的数据库密码与数据卷里的不一致 | 第 4 节 |
| `PUBLIC_BASE_URL is required` 或其他 `... is required` | 根目录 `.env` 缺少生产变量 | 对照 `.env.example` 补全。不要通过去掉 overlay 绕过 |
| `P3009`、`P3018` | 数据库迁移失败 | 不要 reset。先备份（见第 4.2 节第 3 步），再按 [database-migrations.md](database-migrations.md) 处理，或把脱敏日志交给开发 |
| `container bestar_postgres_local is unhealthy`，PostgreSQL 日志有 `database system was not properly shut down` 或 `automatic recovery in progress` | 非正常关机后，PostgreSQL 正在自动恢复，耗时超过了健康检查的等待时间 | 等 1–2 分钟，日志出现 `database system is ready to accept connections` 后，重新执行第 1 节的 `up -d` |
| `No space left on device` | 磁盘已满 | 清理磁盘和过期备份；在 Git Bash 中运行 `scripts/check-disk-usage.sh` |
| `The container name "/bestar_..." is already in use` | 曾经用别的项目名启动过（`-p`、`COMPOSE_PROJECT_NAME`，或从别的目录启动） | 第 5 节 |
| `WAGE_TEMPLATE_...` | API 启动第一步的工资模板预检失败 | 确认 checkout 完整，且 `apps/worker-python/templates/wage/` 未被改动，然后重新 build `api` |
| `TOKEN_FILE_...`，或 `cloudflared` unhealthy | Tunnel token 文件缺失、格式错误或权限不对 | 按 Cloudflare runbook 的 token 章节处理 |
| 公网访问返回 403 `LAN_BROWSER_INGRESS_MISMATCH` | Cloudflare Published Route 指向了局域网端口 80 | 在 Cloudflare 中把 Service URL 改为 `http://nginx:8080` |
| 系统能启动，但生成拆柜报告失败 | `samples/templates/卸柜报告-En.xlsx` 不在 Git 中，没有拷贝到目标机 | 按 [production-deployment-beginner-guide.md](production-deployment-beginner-guide.md) 拷贝模板后重新 build |

## 4. `P1000` 的处理

### 4.1 先判断是哪一种情况

- **情况 A：之前能正常运行，这次启动方式不对。**
  之前一直用第 1 节的命令运行正常，某次用了开发命令，或漏了 `--env-file` 或 overlay。
  这时数据卷里的密码没问题，只是这次的容器配置错了，用正确命令重建即可（第 4.2 节）。
- **情况 B：用正确命令启动，仍然报 `P1000`。**
  说明数据卷里的密码与 `.env` 不一致。常见原因有两个：
  - 新目标机第一次 `up` 时用了开发命令，数据卷按开发默认密码完成了初始化；
  - 后来改过 `.env` 里的 `POSTGRES_PASSWORD`。这个变量只在数据卷**第一次初始化时**生效，之后再改 `.env` 不会改变数据库里的密码。

  处理方法见第 4.3 节。

### 4.2 情况 A：用正确命令重建

1. 暂停业务写入（通知办公室和仓库暂停导入、生成和扫码）。
2. 检查 BullMQ 队列。Redis 没有持久化，重建会清空队列，所以以下六项必须全部为 `0`：

   ```powershell
   $bestarQueue = 'bull:bestar-async-jobs'
   docker exec bestar_redis_local redis-cli LLEN "${bestarQueue}:active"
   docker exec bestar_redis_local redis-cli LLEN "${bestarQueue}:wait"
   docker exec bestar_redis_local redis-cli LLEN "${bestarQueue}:paused"
   docker exec bestar_redis_local redis-cli ZCARD "${bestarQueue}:delayed"
   docker exec bestar_redis_local redis-cli ZCARD "${bestarQueue}:prioritized"
   docker exec bestar_redis_local redis-cli ZCARD "${bestarQueue}:waiting-children"
   ```

   只要有一项不为 0，就先等任务完成，或由业务负责人决定，不要继续重建。

3. 备份数据库。要明确使用 Git Bash，不要用 `C:\Windows\System32\bash.exe`：

   ```powershell
   $env:BACKUP_DIR = '/c/bestar-backups'
   & 'C:\Program Files\Git\bin\bash.exe' scripts/backup-postgres.sh
   Remove-Item Env:BACKUP_DIR
   ```

   确认 `C:\bestar-backups` 中新生成的 `.sql` 文件不是空文件。备份脚本在容器内执行，
   即使 API 正在报 `P1000`，备份也能正常完成。

4. 确认配置能解析出 7 个服务（只输出服务名，不要输出完整 config）：

   ```powershell
   docker compose @bestarCompose --profile public-tunnel config --services
   ```

   结果必须包含 `postgres`、`redis`、`api`、`web`、`worker-python`、`nginx` 和 `cloudflared`。

5. 构建 API，然后用同一套参数重建：

   ```powershell
   docker compose @bestarCompose --profile public-tunnel build api
   docker compose @bestarCompose --profile public-tunnel stop cloudflared nginx web api
   docker compose @bestarCompose --profile public-tunnel up -d --force-recreate
   ```

   这样会保留 PostgreSQL 数据卷和 `storage/`。

6. 按第 6 节验收。

### 4.3 情况 B：让数据库密码与 `.env` 对齐

这不是"轮换密码"，而是把数据库改回 `.env` 中记录的那个密码。必须由获授权的管理员操作。

1. 完成第 4.2 节的第 1–3 步（暂停业务、检查队列、备份）。
2. 管理员核对：根目录 `.env` 中的 `POSTGRES_PASSWORD` 与密码管理器中记录的生产数据库密码一致。
   不要在屏幕上显示或朗读这个密码。如果两者不一致，先确定哪一个才是正确的，再继续。
3. 进入 PostgreSQL 容器。容器内部的本地连接不需要密码：

   ```powershell
   docker exec -it bestar_postgres_local psql -U bestar -d bestar_unloading
   ```

   如果 `.env` 中的 `POSTGRES_USER` 或 `POSTGRES_DB` 不是默认的 `bestar` 和 `bestar_unloading`，
   就把命令中的这两个值换成 `.env` 里的值。如果提示 `role "..." does not exist`，说明数据卷是用另一个用户名初始化的。
   此时停止操作，联系开发处理。

4. 在 `psql` 中执行以下命令，按提示输入两次 `.env` 中的密码（输入时不显示），然后退出：

   ```text
   \password bestar
   \q
   ```

   不要使用 `ALTER ROLE ... PASSWORD '明文'`，否则密码会留在命令历史里。

5. 用正确命令重建 API：

   ```powershell
   docker compose @bestarCompose --profile public-tunnel up -d --force-recreate api
   ```

6. 按第 6 节验收。如果仍然报 `P1000`，停止操作，不要再尝试别的密码；把脱敏日志交给开发。

## 5. 容器名冲突，或疑似存在多份数据

```powershell
docker compose ls -a
docker volume ls --filter "name=bestar_postgres_data"
```

- 正确命令的项目名默认是 `docker`（取自 `infra/docker` 目录名），对应的数据卷是 `docker_bestar_postgres_data`。
- 如果只有这一个数据卷：冲突的容器来自旧项目名。用 `docker compose -p <旧项目名> down` 删除那些旧容器（**不要加 `-v`**），然后执行第 1 节的 `up -d`。
- 如果有**多个** `*_bestar_postgres_data` 数据卷：业务数据可能在其中任意一个里。停止操作，不要删除任何数据卷，交给开发判断。

## 6. 恢复后的验收

```powershell
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
docker inspect --format '{{.State.Status}}|{{.State.Health.Status}}|{{.RestartCount}}' bestar_api_local
docker logs --since 10m bestar_api_local
docker compose @bestarCompose --profile public-tunnel exec -T api pnpm --filter api prisma migrate status
& 'C:\Program Files\Git\bin\bash.exe' scripts/healthcheck.sh
docker compose @bestarCompose --profile public-tunnel-test run --rm --no-deps tunnel-origin-probe
```

以下条件全部满足后，才能恢复业务：

- 7 个服务全部 healthy，API 的 restart count 不再增加；
- API 日志中没有新的 `P1000`、`P3009`、`P3018`；
- `migrate status` 显示 up to date；
- healthcheck 和 origin probe 都通过；
- PostgreSQL 和 Redis 只显示容器端口（`5432/tcp`、`6379/tcp`），**不能**出现 `0.0.0.0:<端口>->`；
- 在无痕窗口中访问公网地址能打开 Bestar 登录页，局域网地址也能登录。

## 7. 新目标机首次部署时的预防

- **第一次执行 `up` 之前**，必须先对照 `.env.example` 把根目录 `.env` 填完整，并且第一次就用第 1 节的命令。否则数据卷会按开发默认密码完成初始化，以后每次启动都会进入情况 B。
- 在 Docker Desktop 设置中开启 "Start Docker Desktop when you sign in"。没有开启时，电脑重启后容器不会自动恢复。注意：Docker Desktop 要在 Windows 用户登录之后才会启动。
- 把 `samples/templates/卸柜报告-En.xlsx`（以及中文模板）拷贝到目标机，再执行 build。
- Tunnel token 放在 `.secrets/cloudflare-tunnel-token`，文件权限按 Cloudflare runbook 设置。
- 首次启动后，按 [production-deployment-beginner-guide.md](production-deployment-beginner-guide.md) 用 seed 创建管理员账号。

## 8. 找开发求助时提供这些信息

- 实际执行过的完整命令（PowerShell 历史可以用 `Get-History` 查看）；
- `docker ps -a` 的输出；
- `bestar_api_local` 和 `bestar_postgres_local` 日志中的**第一条**错误（已打码）；
- 这台机器是首次部署，还是之前一直运行正常。
