import asyncio
import os
import re
from pathlib import Path
from dotenv import load_dotenv
from pyrogram import Client

ROOT_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT_DIR / ".env"

load_dotenv(ENV_PATH)


def upsert_env_var(env_path: Path, key: str, value: str) -> None:
    content = env_path.read_text(encoding="utf-8") if env_path.exists() else ""
    pattern = re.compile(rf"^{re.escape(key)}=.*$", re.MULTILINE)
    line = f"{key}={value}"
    if pattern.search(content):
        content = pattern.sub(line, content, count=1)
    else:
        if content and not content.endswith("\n"):
            content += "\n"
        content += f"{line}\n"
    env_path.write_text(content, encoding="utf-8")


async def main():
    print("=" * 60)
    print("  Telegram Voice Chat Assistant — One-Time MTProto Login")
    print("=" * 60)
    print("Note: Use an assistant Telegram account (or your own account)")
    print("that has joined your Telegram group.\n")

    api_id_str = (os.getenv("TELEGRAM_API_ID") or "").strip()
    api_hash = (os.getenv("TELEGRAM_API_HASH") or "").strip()

    if not api_id_str:
        print("Get API_ID & API_HASH free at: https://my.telegram.org -> API development tools")
        api_id_str = input("Enter TELEGRAM_API_ID: ").strip()
    if not api_hash:
        api_hash = input("Enter TELEGRAM_API_HASH: ").strip()

    api_id = int(api_id_str)

    async with Client(
        name="voice_assistant_login",
        api_id=api_id,
        api_hash=api_hash,
        in_memory=True,
    ) as app:
        me = await app.get_me()
        session_string = await app.export_session_string()

        upsert_env_var(ENV_PATH, "TELEGRAM_API_ID", str(api_id))
        upsert_env_var(ENV_PATH, "TELEGRAM_API_HASH", api_hash)
        upsert_env_var(ENV_PATH, "TELEGRAM_SESSION_STRING", session_string)

        print("\n" + "=" * 60)
        print(f"SUCCESS! Logged in as: {me.first_name} (@{me.username or 'no_username'}, ID: {me.id})")
        print(f"Saved TELEGRAM_API_ID, TELEGRAM_API_HASH & TELEGRAM_SESSION_STRING to:\n  {ENV_PATH}")
        print("\nNext steps:")
        print("1. Make sure this account has joined your Telegram group.")
        print("2. Restart the Node server: node app.js")
        print("3. Open a normal Video Chat in the group & send /play <youtube_url>!")
        print("=" * 60)


if __name__ == "__main__":
    asyncio.run(main())
