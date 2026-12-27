"""Discord Bot `winops-discord`: tự động đăng ký máy Windows, autocomplete tên máy, cảnh báo offline và duyệt lệnh AI."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Literal

from . import deploy, protocol, store

logger = logging.getLogger("winops.discord")
EMBED_LIMIT = 950
DEFAULT_CMD_TIMEOUT = 25


@dataclass(frozen=True)
class BotConfig:
    token: str
    channel_id: int
    allowed_users: frozenset[int]
    guild_id: int | None = None
    restrict_channel: bool = False
    clean_messages: bool = True

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> BotConfig:
        src = os.environ if env is None else env
        token = (src.get("WINOPS_DISCORD_TOKEN") or "").strip()
        if not token:
            raise ValueError("Thiếu biến môi trường WINOPS_DISCORD_TOKEN.")

        raw_chan = (src.get("WINOPS_DISCORD_CHANNEL_ID") or "").strip()
        if not raw_chan.isdigit():
            raise ValueError("Thiếu hoặc sai định dạng WINOPS_DISCORD_CHANNEL_ID (phải là số nguyên).")

        raw_users = (src.get("WINOPS_DISCORD_ALLOWED_USERS") or "").strip()
        users: set[int] = set()
        for item in raw_users.split(","):
            item = item.strip()
            if not item:
                continue
            if not item.isdigit():
                raise ValueError(f"WINOPS_DISCORD_ALLOWED_USERS chứa ID không hợp lệ: {item!r}")
            users.add(int(item))
        if not users:
            raise ValueError("Thiếu WINOPS_DISCORD_ALLOWED_USERS (cần ít nhất 1 Discord User ID).")

        raw_guild = (src.get("WINOPS_DISCORD_GUILD_ID") or "").strip()
        if raw_guild and not raw_guild.isdigit():
            raise ValueError(f"WINOPS_DISCORD_GUILD_ID phải là số nguyên: {raw_guild!r}")

        restrict = (src.get("WINOPS_DISCORD_RESTRICT_CHANNEL") or "").strip().lower() in (
            "1", "true", "yes", "on",
        )
        clean_raw = (src.get("WINOPS_DISCORD_CLEAN_MESSAGES") or "1").strip().lower()
        clean = clean_raw not in ("0", "false", "no", "off")
        return cls(
            token=token,
            channel_id=int(raw_chan),
            allowed_users=frozenset(users),
            guild_id=int(raw_guild) if raw_guild else None,
            restrict_channel=restrict,
            clean_messages=clean,
        )


def is_authorized(user_id: int, channel_id: int | None, cfg: BotConfig) -> bool:
    if user_id not in cfg.allowed_users:
        return False
    if cfg.restrict_channel and channel_id != cfg.channel_id:
        return False
    return True


def format_result_text(data: Any) -> str:
    if data is None:
        return "(không có dữ liệu)"
    if isinstance(data, str):
        return data[:EMBED_LIMIT]
    return json.dumps(data, indent=2, ensure_ascii=False)[:EMBED_LIMIT]


def handle_agent_message(content: str) -> dict[str, Any] | None:
    """Xử lý bản tin từ Windows Agent (HELLO / HEARTBEAT / RESULT) và cập nhật SQLite."""
    parsed = protocol.decode_message(content)
    if parsed is None:
        return None
    prefix, data = parsed
    if prefix in (protocol.PREFIX_HELLO, protocol.PREFIX_HEARTBEAT):
        if not data.get("node"):
            return None
        node = store.upsert_node(data)
        return {"kind": prefix, "node": node}
    if prefix == protocol.PREFIX_RESULT:
        task_id = str(data.get("task_id") or "").strip()
        node_name = str(data.get("node") or "unknown").strip()
        if not task_id:
            return None
        ok = bool(data.get("ok", False))
        store.complete_task(
            task_id,
            node=node_name,
            ok=ok,
            data=data.get("data"),
            error=data.get("error"),
        )
        return {"kind": prefix, "task_id": task_id, "task": store.get_task(task_id)}
    return None


def create_bot(cfg: BotConfig):
    try:
        import discord
        from discord import app_commands
        from discord.ext import tasks
    except ImportError as exc:
        raise RuntimeError("Chưa cài discord.py. Hãy chạy: pip install -e '.[discord]'") from exc

    def _task_embed(task: dict[str, Any]) -> discord.Embed:
        status = task["status"]
        color = (
            0x2ECC71
            if status == "done"
            else (0xF1C40F if status in ("queued", "sent", "pending_approval", "partial_failed") else 0xE74C3C)
        )
        embed = discord.Embed(
            title=f"{task['action']} · {task['target']} · {status}",
            color=color,
        )
        embed.add_field(name="Task ID", value=f"`{task['task_id']}`", inline=True)
        embed.add_field(name="Người gọi", value=f"`{task['caller']}`", inline=True)
        if task.get("params"):
            embed.add_field(
                name="Tham số",
                value=f"```json\n{json.dumps(task['params'], ensure_ascii=False)}\n```",
                inline=False,
            )
        if task.get("result_node"):
            embed.add_field(name="Máy phản hồi", value=f"`{task['result_node']}`", inline=True)
        if task.get("error"):
            embed.add_field(name="Lỗi", value=f"```{str(task['error'])[:EMBED_LIMIT]}```", inline=False)
        if task.get("result_data") is not None:
            embed.add_field(
                name="Kết quả",
                value=f"```json\n{format_result_text(task['result_data'])}\n```",
                inline=False,
            )
        embed.set_footer(text=f"WinOps · {task['created_utc']}")
        return embed

    class WinOpsClient(discord.Client):
        def __init__(self) -> None:
            intents = discord.Intents.default()
            super().__init__(intents=intents)
            self.tree = app_commands.CommandTree(self)
            self._waiters: dict[str, asyncio.Future] = {}
            self._cmd_messages: dict[str, discord.Message] = {}
            self._posted_approvals: set[str] = set()
            self._known_online: dict[str, bool] = {}

        async def setup_hook(self) -> None:
            if cfg.guild_id:
                guild = discord.Object(id=cfg.guild_id)
                self.tree.copy_global_to(guild=guild)
                await self.tree.sync(guild=guild)
                logger.info("Đã sync slash commands cho guild %s", cfg.guild_id)
            else:
                await self.tree.sync()
                logger.info("Đã sync slash commands toàn cục")
            self.poll_mcp_approvals.start()
            self.monitor_node_health.start()

        async def get_control_channel(self):
            ch = self.get_channel(cfg.channel_id)
            if ch is None:
                ch = await self.fetch_channel(cfg.channel_id)
            return ch

        async def _safe_delete(self, msg: discord.Message | None) -> None:
            if not cfg.clean_messages or msg is None:
                return
            try:
                await msg.delete()
            except discord.DiscordException:
                pass

        async def dispatch_command(
            self,
            *,
            caller: str,
            target: str,
            action: str,
            params: dict[str, Any] | None = None,
            existing_task_id: str | None = None,
            timeout: int = DEFAULT_CMD_TIMEOUT,
        ) -> dict[str, Any]:
            clean_target, clean_action, clean_params = protocol.validate_command(target, action, params)
            if existing_task_id is None:
                task = await asyncio.to_thread(
                    store.create_task,
                    caller=caller,
                    target=clean_target,
                    action=clean_action,
                    params=clean_params,
                    status="sent",
                )
            else:
                task = await asyncio.to_thread(store.get_task, existing_task_id)
                if task is None:
                    raise ValueError(f"Không có task {existing_task_id}")
            task_id = task["task_id"]
            loop = asyncio.get_running_loop()
            fut: asyncio.Future = loop.create_future()
            self._waiters[task_id] = fut

            channel = await self.get_control_channel()
            payload = {
                "task_id": task_id,
                "target": clean_target,
                "action": clean_action,
                "params": clean_params,
            }
            sent_msg = await channel.send(protocol.encode_message(protocol.PREFIX_CMD, payload))
            if clean_target.lower() != "all":
                self._cmd_messages[task_id] = sent_msg
            try:
                return await asyncio.wait_for(fut, timeout=timeout)
            except asyncio.TimeoutError:
                await asyncio.to_thread(store.set_task_status, task_id, "timeout", expected="sent")
                return (await asyncio.to_thread(store.get_task, task_id)) or task
            finally:
                self._waiters.pop(task_id, None)
                old_cmd = self._cmd_messages.pop(task_id, None)
                await self._safe_delete(old_cmd)

        async def on_message(self, message: discord.Message) -> None:
            if message.channel.id != cfg.channel_id:
                return
            if self.user is None or message.author.id != self.user.id:
                return
            event = await asyncio.to_thread(handle_agent_message, message.content)
            if event is None:
                return

            kind = event["kind"]
            if kind in (protocol.PREFIX_HELLO, protocol.PREFIX_HEARTBEAT):
                node = event["node"]
                self._known_online[node["name"]] = True
                await self._safe_delete(message)
                if kind == protocol.PREFIX_HELLO and node.get("is_new"):
                    embed = discord.Embed(
                        title=f"🖥️ Máy Windows mới đã tự đăng ký: {node['name']}",
                        color=0x2ECC71,
                    )
                    embed.add_field(name="Hệ điều hành", value=node["os_name"] or "Windows", inline=True)
                    embed.add_field(name="IP cục bộ", value=f"`{node['local_ip'] or 'N/A'}`", inline=True)
                    embed.add_field(
                        name="Tài nguyên",
                        value=f"CPU `{node['cpu_pct']}%` · RAM `{node['ram_pct']}%` · Disk `{node['disk_used_pct']}%`",
                        inline=False,
                    )
                    await message.channel.send(embed=embed)
            elif kind == protocol.PREFIX_RESULT:
                task_id = event["task_id"]
                fut = self._waiters.get(task_id)
                task_obj = event["task"]
                if fut is not None and not fut.done():
                    if task_obj and str(task_obj.get("target", "")).lower() == "all":
                        # Đợi đủ các máy online hoặc timeout nếu là lệnh broadcast 'all'
                        online_cnt = len([n for n in await asyncio.to_thread(store.list_nodes) if n["online"]])
                        got_cnt = len(task_obj.get("result_data") or {}) if isinstance(task_obj.get("result_data"), dict) else 0
                        if online_cnt > 0 and got_cnt >= online_cnt:
                            fut.set_result(task_obj)
                    else:
                        fut.set_result(task_obj)
                await self._safe_delete(message)

        @tasks.loop(seconds=3)
        async def poll_mcp_approvals(self) -> None:
            pending = await asyncio.to_thread(store.list_tasks, 10, status="pending_approval")
            for task in pending:
                tid = task["task_id"]
                if tid in self._posted_approvals:
                    continue
                self._posted_approvals.add(tid)
                if len(self._posted_approvals) > 500:
                    self._posted_approvals.clear()
                    self._posted_approvals.add(tid)
                try:
                    channel = await self.get_control_channel()
                    view = ApprovalView(tid)
                    await channel.send(
                        content=f"⚠️ Yêu cầu mới cần xác nhận từ `{task['caller']}` (`{tid}`):",
                        embed=_task_embed(task),
                        view=view,
                    )
                except Exception as exc:
                    logger.warning("Không gửi được yêu cầu duyệt %s: %s", tid, exc)

        @tasks.loop(seconds=60)
        async def monitor_node_health(self) -> None:
            rows = await asyncio.to_thread(store.list_nodes)
            if not rows:
                return
            channel = None
            for n in rows:
                name = n["name"]
                now_online = bool(n["online"])
                prev_online = self._known_online.get(name)
                self._known_online[name] = now_online
                if prev_online is None or prev_online == now_online:
                    continue
                if channel is None:
                    try:
                        channel = await self.get_control_channel()
                    except Exception:
                        return
                if now_online:
                    embed = discord.Embed(
                        title=f"🟢 Máy Windows kết nối trở lại: {name}",
                        description=f"IP: `{n['local_ip'] or 'N/A'}` · CPU `{n['cpu_pct']}%` · RAM `{n['ram_pct']}%`",
                        color=0x2ECC71,
                    )
                else:
                    embed = discord.Embed(
                        title=f"🔴 Máy Windows mất tín hiệu: {name}",
                        description=f"Không nhận được heartbeat trong `{n['last_seen_ago_sec']}s` qua.",
                        color=0xE74C3C,
                    )
                try:
                    await channel.send(embed=embed)
                except Exception as exc:
                    logger.warning("Không gửi được cảnh báo trạng thái %s: %s", name, exc)

        @poll_mcp_approvals.before_loop
        async def before_poll(self) -> None:
            await self.wait_until_ready()

        @monitor_node_health.before_loop
        async def before_monitor(self) -> None:
            await self.wait_until_ready()

    client = WinOpsClient()

    async def _node_autocomplete(
        interaction: discord.Interaction, current: str
    ) -> list[app_commands.Choice[str]]:
        if not is_authorized(interaction.user.id, interaction.channel_id, cfg):
            return []
        rows = await asyncio.to_thread(store.list_nodes)
        q = current.lower().strip()
        choices: list[app_commands.Choice[str]] = []
        if not q or "all".startswith(q):
            choices.append(app_commands.Choice(name="🌐 all (Tất cả các máy)", value="all"))
        for n in rows:
            if q and q not in n["name"].lower():
                continue
            icon = "🟢" if n["online"] else "🔴"
            label = f"{icon} {n['name']} ({n['local_ip'] or 'N/A'})"[:100]
            choices.append(app_commands.Choice(name=label, value=n["name"]))
            if len(choices) >= 25:
                break
        return choices

    class ApprovalView(discord.ui.View):
        def __init__(self, task_id: str) -> None:
            super().__init__(timeout=1800)
            self.task_id = task_id

        async def _check_admin(self, interaction: discord.Interaction) -> bool:
            if not is_authorized(interaction.user.id, interaction.channel_id, cfg):
                await interaction.response.send_message(
                    "⛔ Chỉ quản trị viên mới được duyệt yêu cầu này.", ephemeral=True
                )
                return False
            return True

        @discord.ui.button(label="Xác nhận chạy", style=discord.ButtonStyle.success)
        async def confirm_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
            if not await self._check_admin(interaction):
                return
            task = await asyncio.to_thread(store.get_task, self.task_id)
            if task is None or task["status"] != "pending_approval":
                await interaction.response.send_message("Yêu cầu này đã được xử lý hoặc không còn tồn tại.", ephemeral=True)
                return
            if store.is_approval_expired(task):
                await asyncio.to_thread(store.set_task_status, self.task_id, "expired", expected="pending_approval")
                await interaction.response.send_message("Yêu cầu này đã quá hạn 30 phút.", ephemeral=True)
                return
            if not await asyncio.to_thread(store.set_task_status, self.task_id, "sent", expected="pending_approval"):
                await interaction.response.send_message("Yêu cầu vừa được xử lý ở nơi khác.", ephemeral=True)
                return
            for child in self.children:
                child.disabled = True
            await interaction.response.edit_message(content=f"⏳ Đang gửi lệnh `{self.task_id}` xuống máy Windows...", view=self)
            done_task = await client.dispatch_command(
                caller=f"discord:{interaction.user.id}",
                target=task["target"],
                action=task["action"],
                params=task["params"],
                existing_task_id=self.task_id,
            )
            await interaction.followup.send(embed=_task_embed(done_task))

        @discord.ui.button(label="Hủy bỏ", style=discord.ButtonStyle.danger)
        async def cancel_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
            if not await self._check_admin(interaction):
                return
            for child in self.children:
                child.disabled = True
            await asyncio.to_thread(store.set_task_status, self.task_id, "declined", expected="pending_approval")
            await interaction.response.edit_message(content=f"🛑 Đã từ chối yêu cầu `{self.task_id}`.", view=self)

    async def _guard(interaction: discord.Interaction) -> bool:
        if not is_authorized(interaction.user.id, interaction.channel_id, cfg):
            await interaction.response.send_message("⛔ Bạn không có quyền sử dụng bot WinOps.", ephemeral=True)
            return False
        return True

    @client.tree.command(name="nodes", description="Liệt kê tất cả máy Windows đã tự đăng ký trên Discord")
    async def cmd_nodes(interaction: discord.Interaction):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        rows = await asyncio.to_thread(store.list_nodes)
        embed = discord.Embed(title="Danh sách máy Windows (Tự động đăng ký qua Discord)", color=0x3498DB)
        if not rows:
            embed.description = "Chưa có máy Windows nào gọi về. Dùng `/install_cmd` để lấy lệnh cài 1 dòng."
        for n in rows[:25]:
            icon = "🟢" if n["online"] else "🔴"
            val = (
                f"{icon} **{n['status'].upper()}** (cách đây `{n['last_seen_ago_sec']}s`)\n"
                f"CPU: `{n['cpu_pct']}%` · RAM: `{n['ram_used_gb']}/{n['ram_total_gb']} GB ({n['ram_pct']}%)` · "
                f"Disk C: `{n['disk_used_pct']}%`\n"
                f"IP: `{n['local_ip'] or 'N/A'}` · Uptime: `{n['uptime'] or 'N/A'}` · RDP: `{'Bật' if n['rdp_enabled'] else 'Tắt'}`"
            )
            embed.add_field(name=n["name"], value=val, inline=False)
        await interaction.followup.send(embed=embed)

    async def _run_readonly(interaction: discord.Interaction, target: str, action: str, params: dict[str, Any] | None = None):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            task = await client.dispatch_command(
                caller=f"discord:{interaction.user.id}",
                target=target,
                action=action,
                params=params,
            )
            await interaction.followup.send(embed=_task_embed(task))
        except (protocol.ProtocolError, ValueError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="ping", description="Kiểm tra máy Windows có đang phản hồi qua Discord hay không")
    @app_commands.describe(target="Chọn máy Windows (hoặc all)")
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_ping(interaction: discord.Interaction, target: str):
        await _run_readonly(interaction, target, "ping")

    @client.tree.command(name="health", description="Đo tức thì CPU, RAM, ổ đĩa, uptime và trạng thái dịch vụ")
    @app_commands.describe(target="Chọn máy Windows (hoặc all)")
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_health(interaction: discord.Interaction, target: str):
        await _run_readonly(interaction, target, "health_check")

    @client.tree.command(name="sysinfo", description="Xem thông tin OS, phần cứng, IP và người dùng đang đăng nhập")
    @app_commands.describe(target="Chọn máy Windows")
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_sysinfo(interaction: discord.Interaction, target: str):
        await _run_readonly(interaction, target, "system_info")

    @client.tree.command(name="processes", description="Xem top tiến trình đang chiếm CPU/RAM nhiều nhất")
    @app_commands.describe(target="Chọn máy Windows", top="Số tiến trình hiển thị (1..25)")
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_processes(interaction: discord.Interaction, target: str, top: int = 10):
        await _run_readonly(interaction, target, "process_list", {"top": top})

    @client.tree.command(name="rdp", description="Kiểm tra trạng thái Remote Desktop (Computer Use) trên máy Windows")
    @app_commands.describe(target="Chọn máy Windows")
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_rdp(interaction: discord.Interaction, target: str):
        await _run_readonly(interaction, target, "rdp_info")

    @client.tree.command(name="service", description="Xem trạng thái hoặc khởi động lại dịch vụ Windows (trong allowlist)")
    @app_commands.describe(
        target="Chọn máy Windows",
        name="Tên dịch vụ Windows (vd: Spooler, wuauserv, TermService)",
        action="status (chỉ xem) hoặc restart (cần bấm xác nhận)",
    )
    @app_commands.autocomplete(target=_node_autocomplete)
    async def cmd_service(
        interaction: discord.Interaction,
        target: str,
        name: str,
        action: Literal["status", "restart"] = "status",
    ):
        if action == "status":
            await _run_readonly(interaction, target, "service_status", {"service_name": name})
            return
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            clean_target, clean_action, clean_params = protocol.validate_command(
                target, "service_restart", {"service_name": name}
            )
            task = await asyncio.to_thread(
                store.create_task,
                caller=f"discord:{interaction.user.id}",
                target=clean_target,
                action=clean_action,
                params=clean_params,
                status="pending_approval",
            )
            client._posted_approvals.add(task["task_id"])
            await interaction.followup.send(
                content=f"⚠️ Xác nhận khởi động lại dịch vụ `{name}` trên `{clean_target}`:",
                embed=_task_embed(task),
                view=ApprovalView(task["task_id"]),
            )
        except (protocol.ProtocolError, ValueError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="remove_node", description="Xóa một máy Windows cũ khỏi danh sách quản lý")
    @app_commands.describe(node="Tên máy Windows cần xóa")
    @app_commands.autocomplete(node=_node_autocomplete)
    async def cmd_remove_node(interaction: discord.Interaction, node: str):
        if not await _guard(interaction):
            return
        await interaction.response.defer(ephemeral=True)
        removed = await asyncio.to_thread(store.remove_node, node)
        client._known_online.pop(node, None)
        if removed:
            await interaction.followup.send(f"🗑️ Đã xóa máy `{node}` khỏi danh sách.", ephemeral=True)
        else:
            await interaction.followup.send(f"❌ Không tìm thấy máy `{node}`.", ephemeral=True)

    @client.tree.command(name="history", description="Xem lịch sử lệnh đã chạy hoặc chi tiết 1 task_id")
    @app_commands.describe(limit="Số dòng gần nhất (1..20)", task_id="Mã task_id cần xem chi tiết")
    async def cmd_history(interaction: discord.Interaction, limit: int = 10, task_id: str | None = None):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        if task_id:
            record = await asyncio.to_thread(store.get_task, task_id)
            if record is None:
                await interaction.followup.send(f"❌ Không tìm thấy task `{task_id}`.")
                return
            await interaction.followup.send(embed=_task_embed(record))
            return
        rows = await asyncio.to_thread(store.list_tasks, max(1, min(limit, 20)))
        embed = discord.Embed(title="Lịch sử thực thi WinOps", color=0x9B59B6)
        lines = [
            f"`{r['task_id']}` · `{r['action']}` → `{r['target']}` · **{r['status']}** ({r['caller']})"
            for r in rows
        ]
        embed.description = "\n".join(lines) if lines else "Chưa có tác vụ nào."
        await interaction.followup.send(embed=embed)

    @client.tree.command(name="install_cmd", description="Sinh 1 dòng lệnh PowerShell cài Windows Agent (chạy nền + bật sẵn RDP)")
    @app_commands.describe(
        enable_rdp="Bật sẵn Remote Desktop cho Computer Use (Windows Pro, mặc định True)",
        poll_seconds="Chu kỳ kiểm tra lệnh mới (giây, mặc định 5)",
        heartbeat_seconds="Chu kỳ gửi heartbeat (giây, mặc định 60)",
        node_name="Tên hiển thị tùy chỉnh (mặc định tự lấy tên máy Windows)",
    )
    async def cmd_install_cmd(
        interaction: discord.Interaction,
        enable_rdp: bool = True,
        poll_seconds: int = 5,
        heartbeat_seconds: int = 60,
        node_name: str | None = None,
    ):
        if not await _guard(interaction):
            return
        await interaction.response.defer(ephemeral=True)
        try:
            cmd = await asyncio.to_thread(
                deploy.windows_install_command,
                bot_token=cfg.token,
                channel_id=cfg.channel_id,
                poll_seconds=poll_seconds,
                heartbeat_seconds=heartbeat_seconds,
                node_name=node_name,
                enable_rdp=enable_rdp,
            )
            await interaction.followup.send(
                "Dán lệnh sau vào **PowerShell (Run as Administrator)** trên máy Windows "
                "(chạy nền không cửa sổ đen, tự hiện tên máy trên Discord):\n"
                f"```powershell\n{cmd}\n```",
                ephemeral=True,
            )
        except (protocol.ProtocolError, ValueError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}", ephemeral=True)

    return client


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    cfg = BotConfig.from_env()
    client = create_bot(cfg)
    client.run(cfg.token)


if __name__ == "__main__":
    main()
