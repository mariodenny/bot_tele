import asyncio
import logging
import os
import shutil
import sys
from collections import deque
from datetime import datetime
from pathlib import Path
from aiohttp import web, ClientSession
from dotenv import load_dotenv
from pyrogram import Client
from pytgcalls import PyTgCalls, filters
from pytgcalls.types import MediaStream, AudioQuality, GroupCallConfig, Update, ChatUpdate

ROOT_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT_DIR / ".env"
load_dotenv(ENV_PATH)

# Ensure bundled ffmpeg-static and ffprobe-static are discoverable by py-tgcalls/ntgcalls
EXTRA_BIN_DIRS = []
FFMPEG_DIR = ROOT_DIR / "node_modules" / "ffmpeg-static"
if FFMPEG_DIR.exists():
    EXTRA_BIN_DIRS.append(str(FFMPEG_DIR))

FFPROBE_ROOT = ROOT_DIR / "node_modules" / "ffprobe-static" / "bin"
if FFPROBE_ROOT.exists():
    win_x64_ffprobe = FFPROBE_ROOT / "win32" / "x64" / "ffprobe.exe"
    linux_x64_ffprobe = FFPROBE_ROOT / "linux" / "x64" / "ffprobe"
    if os.name == "nt" and win_x64_ffprobe.is_file():
        EXTRA_BIN_DIRS.append(str(win_x64_ffprobe.parent))
    elif os.name != "nt" and linux_x64_ffprobe.is_file():
        EXTRA_BIN_DIRS.append(str(linux_x64_ffprobe.parent))
    else:
        target_name = "ffprobe.exe" if os.name == "nt" else "ffprobe"
        for candidate in FFPROBE_ROOT.rglob(target_name):
            if candidate.is_file():
                EXTRA_BIN_DIRS.append(str(candidate.parent))
                break

if EXTRA_BIN_DIRS:
    os.environ["PATH"] = f"{os.pathsep.join(EXTRA_BIN_DIRS)}{os.pathsep}{os.environ.get('PATH', '')}"

VOICE_PORT = int(os.getenv("VOICE_WORKER_PORT", "3099"))
NODE_PORT = int(os.getenv("PORT", "3000"))
NODE_CALLBACK_URL = f"http://127.0.0.1:{NODE_PORT}/api/music/stream-ended"
DEBUG_MODE = os.getenv("VOICE_DEBUG", "true").lower() in ("1", "true", "yes", "on")

API_ID_RAW = (os.getenv("TELEGRAM_API_ID") or "").strip()
API_HASH = (os.getenv("TELEGRAM_API_HASH") or "").strip()
SESSION_STRING = (os.getenv("TELEGRAM_SESSION_STRING") or "").strip()

# Configure detailed logging for debugging py-tgcalls & ffmpeg
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%H:%M:%S",
    stream=sys.stdout,
)
if DEBUG_MODE:
    logging.getLogger("pytgcalls").setLevel(logging.DEBUG)
    logging.getLogger("ffmpeg").setLevel(logging.DEBUG)
    logging.getLogger("ntgcalls").setLevel(logging.DEBUG)
else:
    logging.getLogger("pytgcalls").setLevel(logging.INFO)
logging.getLogger("pyrogram").setLevel(logging.WARNING)

recent_logs = deque(maxlen=60)


def dlog(msg: str):
    ts = datetime.now().strftime("%H:%M:%S")
    line = f"[{ts}] [VoiceWorker] {msg}"
    recent_logs.append(line)
    print(line, flush=True)


state = {
    "ready": False,
    "assistant_id": None,
    "assistant_name": None,
    "assistant_username": None,
    "active_chats": set(),
    "active_files": {},
    "monitors": {},
    "app": None,
    "call_py": None,
}


async def notify_node_stream_ended(chat_id: int, reason: str = "stream_end"):
    dlog(f"Notifying Node stream-ended for chat={chat_id} reason={reason}")
    try:
        async with ClientSession() as session:
            async with session.post(
                NODE_CALLBACK_URL,
                json={"chat_id": int(chat_id), "reason": reason},
                timeout=5,
            ) as resp:
                dlog(f"Node stream-ended callback HTTP {resp.status}")
    except Exception as exc:
        dlog(f"Failed to notify Node stream_ended for {chat_id}: {exc}")


async def warm_peer_cache(app: Client):
    try:
        count = 0
        async for _ in app.get_dialogs(limit=100):
            count += 1
        dlog(f"Warmed peer cache ({count} dialogs).")
    except Exception as exc:
        dlog(f"Peer cache warm warning: {exc}")


async def ensure_peer_known(app: Client, chat_id: int):
    try:
        chat = await app.get_chat(chat_id)
        dlog(f"Resolved chat {chat_id}: title='{getattr(chat, 'title', None)}' type={getattr(chat, 'type', None)}")
    except Exception:
        await warm_peer_cache(app)
        chat = await app.get_chat(chat_id)
        dlog(f"Resolved chat after cache warm {chat_id}: title='{getattr(chat, 'title', None)}'")


def stop_monitor(chat_id: int):
    task = state["monitors"].pop(chat_id, None)
    if task and not task.done():
        task.cancel()


async def monitor_playback(chat_id: int, audio_path: str):
    call_py: PyTgCalls = state["call_py"]
    last_time = -1
    stalled_ticks = 0
    tick = 0
    try:
        while chat_id in state["active_chats"]:
            await asyncio.sleep(3)
            tick += 1
            try:
                calls = call_py.calls
                call_info = calls.get(chat_id)
            except Exception as e:
                call_info = f"error({e})"

            try:
                played_sec = await call_py.time(chat_id)
            except Exception as e:
                played_sec = f"err:{e}"

            file_exists = Path(audio_path).exists()
            file_size = Path(audio_path).stat().st_size if file_exists else 0

            # Log every 3s for first 30s, then every 15s
            if tick <= 10 or tick % 5 == 0:
                dlog(
                    f"[DEBUG HEARTBEAT] chat={chat_id} time={played_sec}s call={call_info} "
                    f"file_exists={file_exists} size={file_size}"
                )

            if isinstance(played_sec, int):
                if played_sec == last_time:
                    stalled_ticks += 1
                    if stalled_ticks == 2:
                        dlog(
                            f"[DEBUG WARNING] Playback time STALLED at {played_sec}s for 6s! "
                            f"call={call_info}"
                        )
                else:
                    stalled_ticks = 0
                    last_time = played_sec
    except asyncio.CancelledError:
        pass


# --- HTTP Endpoints ---
async def handle_health(request: web.Request):
    return web.json_response(
        {
            "ready": state["ready"],
            "assistant_id": state["assistant_id"],
            "assistant_name": state["assistant_name"],
            "assistant_username": state["assistant_username"],
            "active_chats": list(state["active_chats"]),
            "ffmpeg": shutil.which("ffmpeg"),
            "ffprobe": shutil.which("ffprobe"),
        }
    )


async def handle_debug(request: web.Request):
    call_py: PyTgCalls = state["call_py"]
    calls_dump = {}
    times_dump = {}
    if call_py and state["ready"]:
        try:
            for cid, info in call_py.calls.items():
                calls_dump[str(cid)] = str(info)
                try:
                    times_dump[str(cid)] = await call_py.time(cid)
                except Exception as e:
                    times_dump[str(cid)] = f"err:{e}"
        except Exception as e:
            calls_dump["error"] = str(e)

    return web.json_response(
        {
            "ready": state["ready"],
            "assistant_id": state["assistant_id"],
            "assistant_name": state["assistant_name"],
            "active_chats": list(state["active_chats"]),
            "active_files": {str(k): v for k, v in state["active_files"].items()},
            "calls": calls_dump,
            "playback_times": times_dump,
            "ffmpeg": shutil.which("ffmpeg"),
            "ffprobe": shutil.which("ffprobe"),
            "recent_logs": list(recent_logs),
        }
    )


async def handle_play(request: web.Request):
    if not state["ready"]:
        return web.json_response({"success": False, "error": "Voice worker is not ready yet."}, status=503)

    body = await request.json()
    chat_id = int(body["chat_id"])
    audio_path = str(body["audio_path"])

    path_obj = Path(audio_path)
    if not path_obj.exists():
        return web.json_response({"success": False, "error": f"Audio file not found: {audio_path}"}, status=400)

    app: Client = state["app"]
    call_py: PyTgCalls = state["call_py"]

    try:
        dlog(f"POST /play chat={chat_id} file={audio_path} size={path_obj.stat().st_size} bytes")
        await ensure_peer_known(app, chat_id)

        stream = MediaStream(
            audio_path,
            audio_parameters=AudioQuality.HIGH,
            video_flags=MediaStream.Flags.IGNORE,
        )
        # Pre-check stream so we can log the exact generated ffmpeg command
        await stream.check_stream()
        dlog(f"MediaStream checked OK -> mic_cmd={getattr(stream.microphone, 'path', None)}")

        await call_py.play(
            chat_id,
            stream,
            config=GroupCallConfig(auto_start=True),
        )
        state["active_chats"].add(chat_id)
        state["active_files"][chat_id] = audio_path

        # Ensure assistant is unmuted in the group call
        try:
            unmuted = await call_py.unmute(chat_id)
            dlog(f"call_py.unmute({chat_id}) -> {unmuted}")
        except Exception as ue:
            dlog(f"call_py.unmute({chat_id}) warning: {ue}")

        # Log current participants & call status
        try:
            participants = await call_py.get_participants(chat_id)
            summary = [
                f"uid={p.user_id}(muted={p.muted},by_admin={p.muted_by_admin})"
                for p in participants
            ]
            dlog(f"Call participants ({len(participants)}): {', '.join(summary)}")
        except Exception as pe:
            dlog(f"get_participants warning: {pe}")

        dlog(f"Active py-tgcalls state: {call_py.calls}")

        stop_monitor(chat_id)
        state["monitors"][chat_id] = asyncio.create_task(monitor_playback(chat_id, audio_path))

        return web.json_response({"success": True, "chat_id": chat_id})
    except Exception as exc:
        err_msg = str(exc)
        dlog(f"Play ERROR in {chat_id}: {type(exc).__name__}: {err_msg}")
        return web.json_response({"success": False, "error": err_msg}, status=500)


async def handle_pause(request: web.Request):
    if not state["ready"]:
        return web.json_response({"success": False, "error": "Voice worker is not ready."}, status=503)
    body = await request.json()
    chat_id = int(body["chat_id"])
    try:
        res = await state["call_py"].pause(chat_id)
        dlog(f"POST /pause chat={chat_id} -> {res}")
        return web.json_response({"success": True, "paused": bool(res)})
    except Exception as exc:
        dlog(f"POST /pause ERROR chat={chat_id}: {exc}")
        return web.json_response({"success": False, "error": str(exc)}, status=500)


async def handle_resume(request: web.Request):
    if not state["ready"]:
        return web.json_response({"success": False, "error": "Voice worker is not ready."}, status=503)
    body = await request.json()
    chat_id = int(body["chat_id"])
    try:
        res = await state["call_py"].resume(chat_id)
        dlog(f"POST /resume chat={chat_id} -> {res}")
        return web.json_response({"success": True, "resumed": bool(res)})
    except Exception as exc:
        dlog(f"POST /resume ERROR chat={chat_id}: {exc}")
        return web.json_response({"success": False, "error": str(exc)}, status=500)


async def handle_leave(request: web.Request):
    if not state["ready"]:
        return web.json_response({"success": False, "error": "Voice worker is not ready."}, status=503)
    body = await request.json()
    chat_id = int(body["chat_id"])
    stop_monitor(chat_id)
    state["active_chats"].discard(chat_id)
    state["active_files"].pop(chat_id, None)
    try:
        await state["call_py"].leave_call(chat_id)
        dlog(f"Left Video Chat {chat_id}.")
        return web.json_response({"success": True})
    except Exception as exc:
        msg = str(exc)
        dlog(f"leave_call({chat_id}) notice: {msg}")
        if "not in a call" in msg.lower() or "no active" in msg.lower():
            return web.json_response({"success": True})
        return web.json_response({"success": False, "error": msg}, status=500)


async def main():
    if not API_ID_RAW or not API_HASH or not SESSION_STRING:
        dlog("Missing TELEGRAM_API_ID, TELEGRAM_API_HASH, or TELEGRAM_SESSION_STRING in .env. Exiting.")
        sys.exit(1)

    dlog(f"Starting with ffmpeg={shutil.which('ffmpeg')} ffprobe={shutil.which('ffprobe')} debug={DEBUG_MODE}")

    app = Client(
        name="voice_assistant",
        api_id=int(API_ID_RAW),
        api_hash=API_HASH,
        session_string=SESSION_STRING,
        in_memory=True,
        no_updates=False,
    )
    call_py = PyTgCalls(app)

    @call_py.on_update(filters.stream_end())
    async def on_stream_end(client: PyTgCalls, update: Update):
        chat_id = int(update.chat_id)
        dlog(f"[EVENT stream_end] chat={chat_id} type={getattr(update, 'stream_type', None)} device={getattr(update, 'device', None)}")
        stop_monitor(chat_id)
        state["active_chats"].discard(chat_id)
        state["active_files"].pop(chat_id, None)
        asyncio.create_task(notify_node_stream_ended(chat_id, "stream_end"))

    ALL_DROP_CHAT_FLAGS = (
        ChatUpdate.Status.LEFT_CALL
        | ChatUpdate.Status.KICKED
        | ChatUpdate.Status.CLOSED_VOICE_CHAT
        | ChatUpdate.Status.DISCARDED_CALL
        | ChatUpdate.Status.LEFT_GROUP
    )

    @call_py.on_update(filters.chat_update(ALL_DROP_CHAT_FLAGS))
    async def on_chat_update(client: PyTgCalls, update: ChatUpdate):
        chat_id = int(update.chat_id)
        status = getattr(update, "status", None)
        dlog(f"[EVENT chat_update] chat={chat_id} status={status}")
        stop_monitor(chat_id)
        if chat_id in state["active_chats"]:
            state["active_chats"].discard(chat_id)
            state["active_files"].pop(chat_id, None)
            asyncio.create_task(notify_node_stream_ended(chat_id, f"chat_update:{status}"))

    @call_py.on_update(filters.call_participant())
    async def on_participant(client: PyTgCalls, update: Update):
        p = getattr(update, "participant", None)
        if p:
            is_self = p.user_id == state["assistant_id"]
            if is_self or DEBUG_MODE:
                dlog(
                    f"[EVENT participant] chat={update.chat_id} uid={p.user_id} "
                    f"{'(ASSISTANT!) ' if is_self else ''}action={getattr(p, 'action', None)} "
                    f"muted={getattr(p, 'muted', None)} muted_by_admin={getattr(p, 'muted_by_admin', None)}"
                )

    await call_py.start()
    me = await app.get_me()
    await warm_peer_cache(app)

    state["app"] = app
    state["call_py"] = call_py
    state["assistant_id"] = me.id
    state["assistant_name"] = " ".join(filter(None, [me.first_name, me.last_name])) or me.username or str(me.id)
    state["assistant_username"] = me.username
    state["ready"] = True

    dlog(f"Logged in as {state['assistant_name']} (@{me.username or 'no_username'}, ID: {me.id})")

    web_app = web.Application()
    web_app.router.add_get("/health", handle_health)
    web_app.router.add_get("/debug", handle_debug)
    web_app.router.add_post("/play", handle_play)
    web_app.router.add_post("/pause", handle_pause)
    web_app.router.add_post("/resume", handle_resume)
    web_app.router.add_post("/leave", handle_leave)

    runner = web.AppRunner(web_app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", VOICE_PORT)
    await site.start()
    dlog(f"Local bridge listening on http://127.0.0.1:{VOICE_PORT}")

    stop_event = asyncio.Event()
    try:
        await stop_event.wait()
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass
    finally:
        for cid in list(state["active_chats"]):
            stop_monitor(cid)
            try:
                await call_py.leave_call(cid)
            except Exception:
                pass
        await runner.cleanup()
        await app.stop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
