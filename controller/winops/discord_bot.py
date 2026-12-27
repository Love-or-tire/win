"""Discord Bot `winops-discord`: điều khiển `winops` (terminal ops + RDP Computer Use) và giám sát node."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from . import audit, deploy, inventory, runner

logger = logging.getLogger("winops.discord")
EMBED_FIELD_LIMIT = 950


@dataclass(frozen=True)
class BotConfig:
    token: str
    allowed_users: frozenset[int]
    channel_id: int | None = None
    restrict_channel: bool = False
    guild_id: int | None = None
    poll_seconds: int = 60
    pubkey_path: Path = Path.home() / ".ssh/winops.pub"

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> BotConfig:
        src = os.environ if env is None else env
        token = (src.get("WINOPS_DISCORD_TOKEN") or "").strip()
        if not token:
            raise ValueError("Thiếu biến môi trường WINOPS_DISCORD_TOKEN.")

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
            raise ValueError(
                "Thiếu WINOPS_DISCORD_ALLOWED_USERS (cần ít nhất 1 Discord User ID để bảo mật)."
            )

        def parse_opt_int(name: str) -> int | None:
            raw = (src.get(name) or "").strip()
            if not raw:
                return None
            if not raw.isdigit():
                raise ValueError(f"{name} phải là số nguyên dương: {raw!r}")
            return int(raw)

        poll_raw = (src.get("WINOPS_DISCORD_POLL_SECONDS") or "60").strip()
        if not poll_raw.isdigit() or int(poll_raw) < 15:
            raise ValueError("WINOPS_DISCORD_POLL_SECONDS phải là số nguyên >= 15.")

        restrict = (src.get("WINOPS_DISCORD_RESTRICT_CHANNEL") or "").strip().lower() in (
            "1", "true", "yes", "on",
        )
        pubkey = Path(src.get("WINOPS_PUBKEY") or (Path.home() / ".ssh/winops.pub"))
        return cls(
            token=token,
            allowed_users=frozenset(users),
            channel_id=parse_opt_int("WINOPS_DISCORD_CHANNEL_ID"),
            restrict_channel=restrict,
            guild_id=parse_opt_int("WINOPS_DISCORD_GUILD_ID"),
            poll_seconds=int(poll_raw),
            pubkey_path=pubkey,
        )


def is_authorized(user_id: int, channel_id: int | None, cfg: BotConfig) -> bool:
    if user_id not in cfg.allowed_users:
        return False
    if cfg.restrict_channel and cfg.channel_id is not None and channel_id != cfg.channel_id:
        return False
    return True


def apply_confirmed_plan(task_id: str, *, caller: str, max_runtime: int = 1800) -> str:
    """Áp dụng kế hoạch đã được người dùng xác nhận qua nút bấm Discord (giữ nguyên mọi lớp bảo vệ)."""
    task = runner.check_applicable(task_id)
    if not audit.set_confirm(task_id, "confirmed", expected="planned"):
        raise runner.WinopsError("Kế hoạch này vừa được dùng ở nơi khác.")
    params = task["params"]
    return runner.execute(
        task["playbook"],
        task["target"],
        params["vars"],
        caller=caller,
        check=False,
        forks=params["forks"],
        timeout=params["timeout"],
        max_runtime=max_runtime,
        parent_id=task_id,
    )


def decline_plan(task_id: str) -> bool:
    """Đánh dấu kế hoạch đã bị từ chối trên Discord."""
    runner.check_applicable(task_id)
    return audit.set_confirm(task_id, "declined", expected="planned")


def format_task_summary(task: dict) -> tuple[str, int, list[tuple[str, str]]]:
    """Chuẩn bị (title, color, fields) để hiển thị kết quả task trong Discord Embed."""
    if task["dry_run"]:
        mode = "XEM TRƯỚC (--check --diff)"
    else:
        mode = "ÁP DỤNG" if task["confirm_status"] == "confirmed" else "CHỈ ĐỌC"
    title = f"{task['playbook']} · {task['target']} · {mode}"
    color = 0x2ECC71 if task["exit_code"] == 0 else 0xE74C3C
    if task["dry_run"] and task["confirm_status"] == "planned" and task["exit_code"] == 0:
        color = 0xF1C40F

    fields: list[tuple[str, str]] = [
        ("Task ID", f"`{task['task_id']}`"),
        ("Trạng thái", f"exit `{task['exit_code']}` · `{task['confirm_status']}`"),
    ]
    for row in runner.summarize(task):
        detail = "\n".join(row["detail"]) or "(không có chi tiết)"
        value = f"Kết quả: **{row['status']}** | Thay đổi: `{row['changed']}`\n```{detail[:EMBED_FIELD_LIMIT]}```"
        fields.append((f"Host: {row['host']}", value))
    if task["exit_code"] not in (0, None):
        tail = (task["stderr"] or task["stdout"] or "")[-EMBED_FIELD_LIMIT:]
        if tail:
            fields.append(("Lỗi (cuối log)", f"```{tail}```"))
    return title, color, fields


def build_rdp_info(node_name: str, rdp_user: str = "aiuser") -> dict:
    """Lấy thông tin kết nối Computer Use (Remote Desktop qua Tailscale + Remmina) cho một node."""
    nodes = inventory.list_nodes()
    match = next((n for n in nodes if n["name"].lower() == node_name.lower()), None)
    if match is None:
        raise ValueError(f"Không tìm thấy máy {node_name!r} trong inventory.yml.")
    dns = match["magicdns"]
    return {
        "name": match["name"],
        "magicdns": dns,
        "ip": match["ip"] or "N/A",
        "status": match["status"],
        "groups": match["groups"],
        "remmina_cmd": f"remmina -c rdp://{rdp_user}@{dns}",
        "create_user_ps": f"net user {rdp_user} * /add",
        "enable_rdp_flag": f"-EnableRemoteDesktop -RdpUser \"$env:COMPUTERNAME\\{rdp_user}\"",
    }


def detect_status_changes(previous: dict[str, str], current_nodes: list[dict]) -> list[dict]:
    """Phát hiện các máy vừa thay đổi trạng thái (online <-> offline) giữa 2 lần kiểm tra."""
    changes: list[dict] = []
    for node in current_nodes:
        name = node["name"]
        state = node["status"]
        old = previous.get(name)
        if old is not None and old != state:
            changes.append({
                "name": name,
                "magicdns": node["magicdns"],
                "ip": node["ip"],
                "old": old,
                "new": state,
            })
        previous[name] = state
    return changes


def create_bot(cfg: BotConfig):
    """Khởi tạo Discord Client + Slash Commands (lazy import discord.py)."""
    try:
        import discord
        from discord import app_commands
        from discord.ext import tasks
    except ImportError as exc:
        raise RuntimeError(
            "Chưa cài discord.py. Hãy chạy: pip install -e '.[discord]'"
        ) from exc

    def _task_embed(task: dict) -> discord.Embed:
        title, color, fields = format_task_summary(task)
        embed = discord.Embed(title=title, color=color)
        for name, value in fields[:25]:
            embed.add_field(name=name, value=value, inline=(name in ("Task ID", "Trạng thái")))
        embed.set_footer(text=f"WinOps · caller={task['caller']} · {task['created_utc']}")
        return embed

    class ConfirmPlanView(discord.ui.View):
        def __init__(self, task_id: str, owner_id: int) -> None:
            super().__init__(timeout=1800)
            self.task_id = task_id
            self.owner_id = owner_id

        async def _check_owner(self, interaction: discord.Interaction) -> bool:
            if interaction.user.id != self.owner_id or not is_authorized(
                interaction.user.id, interaction.channel_id, cfg
            ):
                await interaction.response.send_message(
                    "Chỉ người tạo yêu cầu (trong danh sách admin) mới được xác nhận kế hoạch này.",
                    ephemeral=True,
                )
                return False
            return True

        @discord.ui.button(label="Xác nhận áp dụng", style=discord.ButtonStyle.success)
        async def confirm_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
            if not await self._check_owner(interaction):
                return
            for child in self.children:
                child.disabled = True
            await interaction.response.edit_message(content="⏳ Đang áp dụng kế hoạch...", view=self)
            try:
                applied_id = await asyncio.to_thread(
                    apply_confirmed_plan,
                    self.task_id,
                    caller=f"discord:{interaction.user.id}",
                )
                applied = audit.get_task(applied_id)
                await interaction.followup.send(embed=_task_embed(applied))
            except (runner.WinopsError, OSError) as exc:
                await interaction.followup.send(f"❌ Không thể áp dụng task `{self.task_id}`: {exc}")

        @discord.ui.button(label="Hủy bỏ", style=discord.ButtonStyle.danger)
        async def cancel_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
            if not await self._check_owner(interaction):
                return
            for child in self.children:
                child.disabled = True
            try:
                await asyncio.to_thread(decline_plan, self.task_id)
                await interaction.response.edit_message(
                    content=f"🛑 Đã hủy kế hoạch `{self.task_id}`, không thay đổi gì.", view=self
                )
            except (runner.WinopsError, OSError) as exc:
                await interaction.response.edit_message(
                    content=f"⚠️ Không thể hủy `{self.task_id}`: {exc}", view=self
                )

    class WinOpsClient(discord.Client):
        def __init__(self) -> None:
            intents = discord.Intents.default()
            super().__init__(intents=intents)
            self.tree = app_commands.CommandTree(self)
            self._last_states: dict[str, str] = {}

        async def setup_hook(self) -> None:
            if cfg.guild_id:
                guild = discord.Object(id=cfg.guild_id)
                self.tree.copy_global_to(guild=guild)
                await self.tree.sync(guild=guild)
                logger.info("Đã sync slash commands cho guild %s", cfg.guild_id)
            else:
                await self.tree.sync()
                logger.info("Đã sync slash commands toàn cục")
            if cfg.channel_id:
                self.monitor_nodes.change_interval(seconds=cfg.poll_seconds)
                self.monitor_nodes.start()

        @tasks.loop(seconds=60)
        async def monitor_nodes(self) -> None:
            if not cfg.channel_id:
                return
            try:
                current = await asyncio.to_thread(inventory.list_nodes)
            except (OSError, ValueError) as exc:
                logger.warning("Không đọc được danh sách node: %s", exc)
                return
            changes = detect_status_changes(self._last_states, current)
            if not changes:
                return
            channel = self.get_channel(cfg.channel_id)
            if channel is None:
                try:
                    channel = await self.fetch_channel(cfg.channel_id)
                except discord.DiscordException as exc:
                    logger.warning("Không tìm thấy kênh %s: %s", cfg.channel_id, exc)
                    return
            for ch in changes:
                color = 0x2ECC71 if ch["new"] == "online" else 0xE74C3C
                embed = discord.Embed(
                    title=f"Thay đổi trạng thái node: {ch['name']}",
                    description=f"`{ch['old']}` → **`{ch['new']}`**",
                    color=color,
                )
                embed.add_field(name="MagicDNS", value=f"`{ch['magicdns']}`", inline=True)
                embed.add_field(name="Tailscale IP", value=f"`{ch['ip'] or 'N/A'}`", inline=True)
                await channel.send(embed=embed)

        @monitor_nodes.before_loop
        async def before_monitor(self) -> None:
            await self.wait_until_ready()

    client = WinOpsClient()

    async def _guard(interaction: discord.Interaction) -> bool:
        if not is_authorized(interaction.user.id, interaction.channel_id, cfg):
            await interaction.response.send_message(
                "⛔ Bạn không có quyền sử dụng bot WinOps tại đây.", ephemeral=True
            )
            return False
        return True

    @client.tree.command(name="nodes", description="Liệt kê các máy Windows và trạng thái Tailscale")
    async def cmd_nodes(interaction: discord.Interaction):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            rows = await asyncio.to_thread(inventory.list_nodes)
        except (OSError, ValueError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")
            return
        embed = discord.Embed(title="Danh sách máy Windows (WinOps)", color=0x3498DB)
        if not rows:
            embed.description = "Chưa có máy nào trong `inventory.yml`."
        for n in rows[:25]:
            icon = "🟢" if n["status"] == "online" else ("🔴" if n["status"] == "offline" else "⚪")
            val = (
                f"Trạng thái: {icon} **{n['status']}**\n"
                f"MagicDNS: `{n['magicdns']}`\n"
                f"IP: `{n['ip'] or 'N/A'}` · Nhóm: `{', '.join(n['groups'])}`"
            )
            embed.add_field(name=n["name"], value=val, inline=False)
        await interaction.followup.send(embed=embed)

    @client.tree.command(name="health", description="Kiểm tra kết nối SSH, CPU, RAM, ổ đĩa và uptime")
    @app_commands.describe(target="Tên máy hoặc nhóm trong inventory (vd: windows, office, office-pc01)")
    async def cmd_health(interaction: discord.Interaction, target: str = "windows"):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            task_id = await asyncio.to_thread(
                runner.execute,
                "health_check",
                target,
                caller=f"discord:{interaction.user.id}",
                check=True,
            )
            task = audit.get_task(task_id)
            await interaction.followup.send(embed=_task_embed(task))
        except (runner.WinopsError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="service", description="Xem trạng thái hoặc khởi động lại dịch vụ Windows (trong allowlist)")
    @app_commands.describe(
        target="Tên máy hoặc nhóm trong inventory",
        name="Tên dịch vụ Windows (vd: Spooler)",
        action="status (chỉ xem) hoặc restart (xem trước và xác nhận)",
    )
    async def cmd_service(
        interaction: discord.Interaction,
        target: str,
        name: str,
        action: Literal["status", "restart"] = "status",
    ):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        variables = {"service_name": name, "service_action": action}
        try:
            mutating = runner.is_mutating("service_manage", variables)
            task_id = await asyncio.to_thread(
                runner.execute,
                "service_manage",
                target,
                variables,
                caller=f"discord:{interaction.user.id}",
                check=mutating,
            )
            task = audit.get_task(task_id)
            if mutating and task["exit_code"] == 0:
                view = ConfirmPlanView(task_id, interaction.user.id)
                await interaction.followup.send(
                    content=f"⚠️ Kế hoạch `{task_id}` sẵn sàng. Bấm nút bên dưới để xác nhận áp dụng:",
                    embed=_task_embed(task),
                    view=view,
                )
            else:
                await interaction.followup.send(embed=_task_embed(task))
        except (runner.WinopsError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="deploy", description="Xem trước và triển khai ứng dụng MSI từ app_catalog")
    @app_commands.describe(
        target="Tên máy hoặc nhóm trong inventory",
        app="Tên ứng dụng trong app_catalog",
        version="Phiên bản ứng dụng",
    )
    async def cmd_deploy(interaction: discord.Interaction, target: str, app: str, version: str):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        variables = {"app_name": app, "app_version": version}
        try:
            task_id = await asyncio.to_thread(
                runner.execute,
                "app_deploy",
                target,
                variables,
                caller=f"discord:{interaction.user.id}",
                check=True,
            )
            task = audit.get_task(task_id)
            if task["exit_code"] == 0:
                view = ConfirmPlanView(task_id, interaction.user.id)
                await interaction.followup.send(
                    content=f"⚠️ Kế hoạch triển khai `{task_id}` đã xem trước. Bấm để xác nhận:",
                    embed=_task_embed(task),
                    view=view,
                )
            else:
                await interaction.followup.send(embed=_task_embed(task))
        except (runner.WinopsError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="apply", description="Xem lại và duyệt một kế hoạch đang chờ (vd. do AI tạo qua MCP)")
    @app_commands.describe(task_id="Mã task_id cần duyệt")
    async def cmd_apply(interaction: discord.Interaction, task_id: str):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            task = await asyncio.to_thread(runner.check_applicable, task_id)
            view = ConfirmPlanView(task_id, interaction.user.id)
            await interaction.followup.send(
                content=f"📋 Kế hoạch `{task_id}` đang chờ xác nhận:",
                embed=_task_embed(task),
                view=view,
            )
        except (runner.WinopsError, OSError) as exc:
            await interaction.followup.send(f"❌ Không thể duyệt `{task_id}`: {exc}")

    @client.tree.command(name="history", description="Xem lịch sử thực thi audit.db hoặc chi tiết 1 task")
    @app_commands.describe(limit="Số dòng gần nhất (1..20)", task_id="Xem chi tiết JSON của 1 task")
    async def cmd_history(interaction: discord.Interaction, limit: int = 10, task_id: str | None = None):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        if task_id:
            record = await asyncio.to_thread(audit.get_task, task_id)
            if record is None:
                await interaction.followup.send(f"❌ Không có task `{task_id}`.")
                return
            await interaction.followup.send(embed=_task_embed(record))
            return
        rows = await asyncio.to_thread(audit.history, max(1, min(limit, 20)))
        embed = discord.Embed(title="Lịch sử thực thi WinOps", color=0x9B59B6)
        lines = [
            f"`{r['task_id']}` · `{r['playbook']}` → `{r['target']}` · {r['confirm_status']} · exit `{r['exit_code']}` ({r['caller']})"
            for r in rows
        ]
        embed.description = "\n".join(lines) if lines else "Chưa có lịch sử nào."
        await interaction.followup.send(embed=embed)

    @client.tree.command(name="add_node", description="Thêm máy Windows đã vào Tailnet vào inventory.yml")
    @app_commands.describe(name="Tên máy (trùng prefix MagicDNS)", user="Tài khoản SSH Windows", group="Nhóm inventory")
    async def cmd_add_node(interaction: discord.Interaction, name: str, user: str, group: str = "office"):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            dns = await asyncio.to_thread(deploy.add_node, name, group, user)
            await interaction.followup.send(
                f"✅ Đã thêm **{name}** (`{dns}`) vào nhóm `{group}`.\n"
                f"Xác nhận host key trên Linux:\n```bash\nssh -i ~/.ssh/winops -o HostKeyAlgorithms=ssh-ed25519 {user}@{dns}\n```"
            )
        except (ValueError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")

    @client.tree.command(name="win_command", description="Sinh lệnh 1 dòng cài đầy đủ cho Windows (Tailscale + SSH + RDP + Discord Agent)")
    @app_commands.describe(
        disable_sleep="Tắt tự ngủ khi cắm điện",
        remote_desktop="Bật Remote Desktop cho Computer Use (Windows Pro)",
        discord_webhook="Tùy chọn: cài kèm agent nền liên tục báo trạng thái lên Discord Webhook",
        heartbeat_minutes="Chu kỳ gửi heartbeat (phút, mặc định 5)",
        repo="Tùy chọn: owner/ten trên GitHub",
    )
    async def cmd_win_command(
        interaction: discord.Interaction,
        disable_sleep: bool = True,
        remote_desktop: bool = False,
        discord_webhook: str | None = None,
        heartbeat_minutes: int = 5,
        repo: str | None = None,
    ):
        if not await _guard(interaction):
            return
        await interaction.response.defer(ephemeral=True)
        extra = [
            flag
            for flag, on in (
                ("-DisableSleep", disable_sleep),
                ("-EnableRemoteDesktop", remote_desktop),
            )
            if on
        ]
        try:
            cmd = await asyncio.to_thread(
                deploy.windows_command,
                cfg.pubkey_path,
                repo,
                extra,
                discord_webhook,
                heartbeat_minutes,
            )
            await interaction.followup.send(
                f"Dán lệnh sau vào **PowerShell (Run as Administrator)** trên máy Windows:\n```powershell\n{cmd}\n```",
                ephemeral=True,
            )
        except (ValueError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}", ephemeral=True)

    @client.tree.command(name="agent_command", description="Sinh lệnh 1 dòng cài riêng Windows Heartbeat Agent chạy nền không cửa sổ")
    @app_commands.describe(
        webhook="Discord Webhook URL nhận báo cáo định kỳ",
        interval_minutes="Chu kỳ báo cáo (phút, mặc định 5)",
        node_name="Tên hiển thị của máy (mặc định dùng COMPUTERNAME)",
        repo="Tùy chọn: owner/ten trên GitHub",
    )
    async def cmd_agent_command(
        interaction: discord.Interaction,
        webhook: str,
        interval_minutes: int = 5,
        node_name: str | None = None,
        repo: str | None = None,
    ):
        if not await _guard(interaction):
            return
        await interaction.response.defer(ephemeral=True)
        try:
            cmd = await asyncio.to_thread(
                deploy.discord_agent_command, webhook, repo, interval_minutes, node_name
            )
            await interaction.followup.send(
                f"Dán lệnh sau vào **PowerShell (Run as Administrator)** trên Windows "
                f"(tự tạo Scheduled Task chạy ẩn dưới nền không cửa sổ đen):\n```powershell\n{cmd}\n```",
                ephemeral=True,
            )
        except (ValueError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}", ephemeral=True)

    @client.tree.command(name="rdp", description="Thông tin kết nối Computer Use (Remote Desktop qua Tailscale + Remmina)")
    @app_commands.describe(node="Tên máy trong inventory", user="Tài khoản RDP (khuyên dùng tài khoản thường riêng, vd: aiuser)")
    async def cmd_rdp(interaction: discord.Interaction, node: str, user: str = "aiuser"):
        if not await _guard(interaction):
            return
        await interaction.response.defer()
        try:
            info = await asyncio.to_thread(build_rdp_info, node, user)
        except (ValueError, OSError) as exc:
            await interaction.followup.send(f"❌ Lỗi: {exc}")
            return
        color = 0x2ECC71 if info["status"] == "online" else 0xE67E22
        embed = discord.Embed(title=f"Computer Use (RDP) · {info['name']}", color=color)
        embed.add_field(name="Trạng thái Tailscale", value=f"**{info['status']}** (`{info['ip']}`)", inline=True)
        embed.add_field(name="MagicDNS", value=f"`{info['magicdns']}`", inline=True)
        embed.add_field(
            name="1. Tạo tài khoản thường trên Windows (nếu chưa có)",
            value=f"```powershell\n{info['create_user_ps']}\n```",
            inline=False,
        )
        embed.add_field(
            name="2. Mở kết nối từ máy Linux (Remmina)",
            value=f"```bash\n{info['remmina_cmd']}\n```",
            inline=False,
        )
        embed.set_footer(
            text="Lưu ý: Computer Use không đi qua allowlist/audit của winops. Hãy đóng cửa sổ nhạy cảm và giám sát trực tiếp."
        )
        await interaction.followup.send(embed=embed)

    return client


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    cfg = BotConfig.from_env()
    client = create_bot(cfg)
    client.run(cfg.token)


if __name__ == "__main__":
    main()
