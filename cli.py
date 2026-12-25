"""`hermes avatarx ...`: put AvatarX beside this Hermes and keep it running.

`hermes plugins install PortableDiag/avatarx --enable` puts this plugin in place; `hermes avatarx setup`
does the rest and asks for the page's password, so nothing is left to do by hand. Run it as the user Hermes
runs as. Safe to run again: it keeps the password, avatars and keys.

Where it runs, by what the machine has:
  system    root with systemd: its own `avatarx` user, /etc/avatarx and /var/lib/avatarx
  user      a user with systemd: ~/.config/avatarx and ~/.local/share/avatarx
  process   no systemd (a container): $HERMES_HOME/avatarx, started by the gateway

The page never binds every interface, and never a public address: on a machine whose address is public it
stays on loopback, for ssh -L. Whoever logs in acts as the owner, with the agent's tools behind them.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import ipaddress
import json
import os
import platform
import pwd
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

# AVATARX_RELEASES points setup at another copy of the releases (scripts/setup-test.py serves one).
RELEASES = os.environ.get("AVATARX_RELEASES", "https://github.com/PortableDiag/avatarx/releases/download").rstrip("/")
HERE = Path(__file__).resolve().parent
MIN_PASSWORD = 8


def register_cli(parser: argparse.ArgumentParser) -> None:
    subs = parser.add_subparsers(dest="avatarx_command", required=False)
    p = subs.add_parser("setup", help="Install or upgrade AvatarX beside this Hermes; asks for the page's password")
    p.add_argument("--agent", help="the agent's name on the page (otherwise you are asked)")
    p.add_argument("--bin", help="use this avatarx binary instead of downloading one")
    p.add_argument("--ip", help="the LAN address to serve on (default: this machine's)")
    p.add_argument("--local", action="store_true", help="loopback only, nothing on the network")
    p.add_argument("--port", type=int, help="the page's port (default: the next free from 8795)")
    p.add_argument("--password-file", help="the password in a file (otherwise you are asked)")
    p.add_argument("--openai-key-file", help="an OpenAI key for Talk and spoken replies (otherwise you are asked)")
    p.add_argument("--no-voice", action="store_true", help="no voice: chat only, and no question about a key")
    p.add_argument("--own-api-key", action="store_true", help="API_SERVER_KEY is already set: replace it with one only the page holds")
    p.add_argument("--no-restart", action="store_true", help="do not restart the Hermes gateway")
    subs.add_parser("password", help="Set a new password for the page; every login ends at once")
    subs.add_parser("status", help="Is the page up, and has it a password?")
    parser.set_defaults(func=dispatch)


def dispatch(args: argparse.Namespace) -> int:
    sub = getattr(args, "avatarx_command", None) or "status"
    try:
        return {"setup": _setup, "password": _password, "status": _status}[sub](args)
    except SystemExit as e:
        if isinstance(e.code, str):
            print(f"avatarx: {e.code}", file=sys.stderr)
            return 1
        raise


# ------------------------------------------------------------------ where things go

def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")


def _systemd_user() -> bool:
    if not shutil.which("systemctl"):
        return False
    return subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True).returncode == 0


def _mode() -> str:
    root = os.geteuid() == 0
    systemd = os.path.isdir("/run/systemd/system") and shutil.which("systemctl")
    if root and systemd:
        return "system"
    if not root and _systemd_user():
        return "user"
    return "process"


def _paths(mode: str) -> dict:
    if mode == "system":
        return {"etc": Path("/etc/avatarx"), "data": Path("/var/lib/avatarx"), "bin": Path("/usr/local/bin/avatarx"),
                "unit": Path("/etc/systemd/system/avatarx.service")}
    if mode == "user":
        h = Path.home()
        return {"etc": h / ".config/avatarx", "data": h / ".local/share/avatarx", "bin": h / ".local/bin/avatarx",
                "unit": h / ".config/systemd/user/avatarx.service"}
    root = _home() / "avatarx"
    return {"etc": root / "etc", "data": root / "data", "bin": root / "bin/avatarx", "unit": None}


def _installed() -> tuple[str, dict] | None:
    for mode in ("system", "user", "process"):
        try:
            p = _paths(mode)
            if (p["etc"] / "config.toml").exists():
                return mode, p
        except (PermissionError, KeyError, RuntimeError):
            continue
    return None


def _run_bin(mode: str, p: dict, *argv: str, **kw):
    """The avatarx binary against this install's config, as the user that owns its data."""
    cmd = [str(p["bin"]), *argv]
    env = dict(os.environ, AVATARX_CONFIG=str(p["etc"] / "config.toml"))
    if mode == "system":
        cmd = ["runuser", "-u", "avatarx", "--", "env", f"AVATARX_CONFIG={p['etc'] / 'config.toml'}", *cmd]
    return subprocess.run(cmd, env=env, **kw)


# ------------------------------------------------------------------ the process mode's start

def autostart_marker() -> Path:
    return _home() / "avatarx" / "autostart"


def start_process() -> None:
    """With no service manager the gateway starts the page. A second copy fails to bind and exits."""
    p = _paths("process")
    log = open(p["data"] / "server.log", "ab", buffering=0)
    proc = subprocess.Popen([str(p["bin"]), "serve"], env=dict(os.environ, AVATARX_CONFIG=str(p["etc"] / "config.toml")),
                            stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    (p["data"] / "server.pid").write_text(str(proc.pid))


def _stop_process(p: dict) -> None:
    try:
        pid = int((p["data"] / "server.pid").read_text())
        if b"avatarx" in Path(f"/proc/{pid}/cmdline").read_bytes():
            os.kill(pid, 15)
            time.sleep(0.5)
    except (OSError, ValueError):
        pass


# ------------------------------------------------------------------ small helpers

def _binary(args, version: str) -> Path:
    if args.bin:
        b = Path(args.bin)
        if not b.is_file():
            raise SystemExit(f"no such binary: {b}")
        return b
    name = f"avatarx-{platform.machine()}-linux"
    base = f"{RELEASES}/v{version}"
    try:
        sums = urllib.request.urlopen(f"{base}/SHA256SUMS", timeout=30).read().decode()
        want = next(l.split()[0] for l in sums.splitlines() if l.split()[-1] == name)
        data = urllib.request.urlopen(f"{base}/{name}", timeout=300).read()
    except (OSError, StopIteration) as e:
        raise SystemExit(f"could not download {name} for version {version} ({e}). Or pass --bin PATH.")
    if hashlib.sha256(data).hexdigest() != want:
        raise SystemExit(f"{name} does not match SHA256SUMS; not installing it")
    f = Path(tempfile.mkdtemp()) / "avatarx"
    f.write_bytes(data)
    f.chmod(0o755)
    return f


def _version() -> str:
    """The server release to download: VERSION, written beside the plugin by publish.sh (the server
    and the plugin are versioned apart), else the plugin's own version for a private checkout."""
    v = HERE / "VERSION"
    if v.is_file() and v.read_text().strip():
        return v.read_text().strip()
    m = re.search(r"(?m)^version:\s*(\S+)", (HERE / "plugin.yaml").read_text())
    return m.group(1) if m else "0"


def _lan_nets():
    return [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]


def _private(ip: str) -> bool:
    a = ipaddress.ip_address(ip)
    return a.version == 4 and any(a in n for n in _lan_nets())


def _my_ip() -> str:
    """The LAN address. With a VPN on, the default route is the VPN, while the LAN is still there."""
    routed = "127.0.0.1"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))  # no packet is sent: this only asks the routing table
            routed = s.getsockname()[0]
        except OSError:
            pass
    if _private(routed) or not shutil.which("ip"):
        return routed
    out = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True).stdout
    for m in re.finditer(r"^\d+:\s+(\S+)\s+inet\s+([\d.]+)/", out, re.M):
        if not re.match(r"(lo|docker|br-|veth|virbr|tun|tap|wg|tailscale|zt|cni|flannel)", m.group(1)) and _private(m.group(2)):
            return m.group(2)
    return routed


def _where(args) -> tuple[str, bool]:
    """(address, on the network). Never every interface, never a public address."""
    if args.local:
        return "127.0.0.1", False
    if args.ip:
        try:
            ok = _private(args.ip)
        except ValueError:
            raise SystemExit(f"not an address: {args.ip}")
        if not ok:
            raise SystemExit(f"{args.ip} is not a private LAN address. This page holds the agent's tools behind one "
                             "password, so it does not go on a public address. Use --local and ssh -L, or the relay.")
        return args.ip, True
    ip = _my_ip()
    if _private(ip):
        return ip, True
    print("  address   this machine has no private LAN address, so the page stays on loopback; reach it with ssh -L")
    return "127.0.0.1", False


def _free(ip: str, start: int) -> int:
    for port in range(start, start + 50):
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((ip, port))
                return port
            except OSError:
                continue
    raise SystemExit(f"no free port from {start} on {ip}")


def _read_env(path: Path) -> dict:
    out = {}
    for line in path.read_text().splitlines() if path.exists() else []:
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip("\"'")
    return out


def _write_env(path: Path, values: dict) -> None:
    """Set each of ours and leave every other line alone, through a rename so a crash leaves the file whole."""
    lines = [l for l in (path.read_text().splitlines() if path.exists() else []) if l.split("=", 1)[0].strip() not in values]
    lines += [f"{k}={v}" for k, v in values.items()]
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".env.")
    with os.fdopen(fd, "w") as f:
        f.write("\n".join(lines) + "\n")
    if path.exists():
        st = path.stat()
        os.chmod(tmp, st.st_mode & 0o777)
        if os.geteuid() == 0:
            os.chown(tmp, st.st_uid, st.st_gid)
    else:
        os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _api_server_on(path: Path) -> None:
    """The one setting in config.yaml, by a text edit so that comments survive."""
    s = path.read_text() if path.exists() else ""
    new, n = re.subn(r"(?m)^(platforms:\s*\n(?:(?:\s*#.*)?\n|[ \t]+.*\n)*?[ \t]+api_server:[ \t]*\n[ \t]+enabled:[ \t]*)false\b", r"\1true", s)
    if n == 0 and not re.search(r"(?m)^platforms:\s*\n(?:(?:\s*#.*)?\n|[ \t]+.*\n)*?[ \t]+api_server:[ \t]*\n[ \t]+enabled:[ \t]*true\b", s):
        if re.search(r"(?m)^platforms:", s):
            new = re.sub(r"(?m)^platforms:[ \t]*\n", "platforms:\n  api_server:\n    enabled: true\n", s, count=1)
        else:
            new = s.rstrip() + "\n\nplatforms:\n  api_server:\n    enabled: true\n"
    if new != s:
        if s:
            shutil.copy2(path, f"{path}.bak-avatarx-{int(time.time())}")
        path.write_text(new)


def _restart_gateway(mode: str) -> tuple[bool, str]:
    """Hermes's own command, which knows the service it installed; else a service by the usual name."""
    r = subprocess.run(["hermes", "gateway", "restart"], capture_output=True, text=True)
    if r.returncode == 0:
        return True, ""
    why = (r.stderr or r.stdout).strip().splitlines()[-1:] or ["no reason given"]
    if shutil.which("systemctl"):
        ctl = ["systemctl"] + (["--user"] if os.geteuid() != 0 else [])
        if subprocess.run(ctl + ["cat", "hermes-gateway"], capture_output=True).returncode == 0:
            if subprocess.run(ctl + ["restart", "hermes-gateway"], capture_output=True).returncode == 0:
                return True, ""
    return False, why[0][:200]


def _key_now(p: dict) -> str:
    try:
        return (p["etc"] / "agent-api-key").read_text().strip()
    except OSError:
        return ""


def _ask_password(args) -> str:
    if args.password_file:
        pw = Path(args.password_file).read_text().strip()
    elif sys.stdin.isatty():
        print(f"\nChoose the page's password, at least {MIN_PASSWORD} characters. Whoever has it acts as you, with this agent's tools.")
        pw = getpass.getpass("New password: ")
        if pw != getpass.getpass("Again: "):
            raise SystemExit("those two did not match; nothing was changed. Run setup again.")
    else:
        raise SystemExit("no terminal to ask for a password: pass --password-file FILE. Nothing was changed.")
    if len(pw) < MIN_PASSWORD:
        raise SystemExit(f"the password needs at least {MIN_PASSWORD} characters; nothing was changed. Run setup again.")
    return pw


def _ask_openai(args, env: dict) -> str | None:
    """The key's text, or None for no voice."""
    if args.no_voice:
        return None
    if args.openai_key_file:
        return Path(args.openai_key_file).read_text().strip() or None
    if not sys.stdin.isatty():
        return None
    print("\nTalk and spoken replies use OpenAI, on your account, about $0.05 a minute for Talk. Chat works without it.")
    have = env.get("VOICE_TOOLS_OPENAI_KEY") or env.get("OPENAI_API_KEY")
    if have:
        if input("Use the OpenAI key already in Hermes's .env? [Y/n] ").strip().lower() in ("", "y", "yes"):
            return have
    return getpass.getpass("OpenAI key (Enter for no voice): ").strip() or None


def _get(url: str, headers: dict | None = None, timeout: float = 5) -> tuple[int, bytes]:
    ctx = ssl._create_unverified_context() if url.startswith("https") else None  # only asks whether it is up
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=timeout, context=ctx) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except OSError:
        return 0, b""


def _wait(url: str, want: int, seconds: float, headers: dict | None = None) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if _get(url, headers)[0] == want:
            return True
        time.sleep(1)
    return False


def _url(cfg: Path) -> str:
    m = re.search(r'(?m)^bind\s*=\s*"([^"]+)"', cfg.read_text())
    tls = re.search(r"(?m)^tls\s*=\s*true", cfg.read_text())
    return f"{'https' if tls else 'http'}://{m.group(1)}" if m else ""


# ------------------------------------------------------------------ the commands

def _setup(args) -> int:
    hh = _home()
    if not (hh / "config.yaml").exists():
        raise SystemExit(f"no Hermes config at {hh}/config.yaml. Set HERMES_HOME, or run this as the user Hermes runs as.")
    mode = _mode()
    owner = hh.stat()
    if mode == "system" and owner.st_uid != 0:
        raise SystemExit(f"{hh} belongs to {pwd.getpwuid(owner.st_uid).pw_name}, and Hermes runs as that user: run this as them, without sudo.")
    p = _paths(mode)
    cfg = p["etc"] / "config.toml"
    fresh = not cfg.exists()
    has_password = (p["data"] / "password").exists()
    envf = hh / ".env"
    env = _read_env(envf)
    # Everything that can be refused or asked comes first, so a wrong answer changes nothing.
    binary = _binary(args, _version())
    password = None if has_password and not args.password_file else _ask_password(args)
    voice = None
    if fresh or args.openai_key_file or not (p["etc"] / "openai-key").exists():
        voice = _ask_openai(args, env)
    # The stock Docker image makes itself an API key, which looks just like one a person gave to another program.
    own_key = args.own_api_key
    if env.get("API_SERVER_KEY") and not own_key and sys.stdin.isatty() and env["API_SERVER_KEY"] != _key_now(p):
        print("\nHermes's API server already has a key (the Docker image makes one itself). If only the page holds the key, the page counts as you.")
        own_key = input("Give the page its own key? Anything else using the old one stops working. [Y/n] ").strip().lower() in ("", "y", "yes")
    name = args.agent
    if fresh and not name:
        name = input("\nThe agent's name on the page [Hermes]: ").strip() if sys.stdin.isatty() else ""
        name = name or "Hermes"
    print(f"\nAvatarX {_version()}: setting up ({mode} install)")

    # Files.
    if mode == "system" and subprocess.run(["id", "avatarx"], capture_output=True).returncode:
        subprocess.run(["useradd", "-r", "-d", str(p["data"]), "-s", "/usr/sbin/nologin", "avatarx"], check=True)
    for d in (p["etc"], p["data"], p["bin"].parent):
        d.mkdir(parents=True, exist_ok=True)
    os.chmod(p["etc"], 0o700)
    os.chmod(p["data"], 0o700)
    if mode == "process":
        _stop_process(p)
    tmp = p["bin"].with_suffix(".new")
    shutil.copy2(binary, tmp)
    os.chmod(tmp, 0o755)
    os.replace(tmp, p["bin"])
    agent_key = p["etc"] / "agent-api-key"
    if not agent_key.exists():
        fd = os.open(agent_key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.write(fd, os.urandom(32).hex().encode())
        os.close(fd)
    if voice:
        f = p["etc"] / "openai-key"
        f.write_text(voice)
        os.chmod(f, 0o600)

    # The API server: its own key and a free port. Someone else's key stays theirs, and then the page does
    # not count as the owner: another holder of that key could speak as the owner too.
    key = agent_key.read_text().strip()
    theirs = env.get("API_SERVER_KEY", "")
    shared = bool(theirs) and theirs != key and not own_key
    if shared:
        key = theirs
        agent_key.write_text(key)
    api_port = int(env.get("API_SERVER_PORT") or 0) or None
    if api_port is None:
        api_port = 8642 if env.get("API_SERVER_KEY") else _free("127.0.0.1", 8642)
    if fresh:
        ip, net = _where(args)
        port = args.port or _free(ip, 8795)
        lines = [f'bind = "{ip}:{port}"']
        if net:
            lines += ["tls = true", f'tls_names = ["{ip}"]']
        openai = str(p["etc"] / "openai-key") if (p["etc"] / "openai-key").exists() else ""
        lines += [f"agent_name = {json.dumps(name)}", 'agent_kind = "hermes"', f'agent_url = "http://127.0.0.1:{api_port}"',
                  f'agent_key_file = "{agent_key}"', f'openai_key_file = "{openai}"', f'data_dir = "{p["data"]}"']
        cfg.write_text("\n".join(lines) + "\n")
        os.chmod(cfg, 0o600)
    else:
        text = cfg.read_text()
        text = re.sub(r'(?m)^agent_url\s*=.*$', f'agent_url = "http://127.0.0.1:{api_port}"', text)
        if (p["etc"] / "openai-key").exists():
            text = re.sub(r'(?m)^openai_key_file\s*=.*$', f'openai_key_file = "{p["etc"] / "openai-key"}"', text)
        cfg.write_text(text)
    if mode == "system":
        subprocess.run(["chown", "-R", "avatarx:avatarx", str(p["etc"]), str(p["data"])], check=True)
    elif mode == "process" and os.geteuid() == 0:
        subprocess.run(["chown", "-R", f"{owner.st_uid}:{owner.st_gid}", str(hh / "avatarx")], check=True)

    # The password, before the page can be reached.
    if password is not None:
        r = _run_bin(mode, p, "password", input=password + "\n", text=True, capture_output=True)
        if r.returncode:
            raise SystemExit(f"could not set the password: {(r.stderr or r.stdout).strip()}")
        print("  password  set")
    ak = _run_bin(mode, p, "agent-key", capture_output=True, text=True)
    if ak.returncode or not ak.stdout.strip():
        raise SystemExit(f"could not read the page's key: {ak.stderr.strip()}")

    # The service.
    url = _url(cfg)
    if mode == "process":
        autostart_marker().write_text("1\n")
        if os.geteuid() == 0:
            subprocess.run(["chown", f"{owner.st_uid}:{owner.st_gid}", str(autostart_marker())], check=True)
        else:
            start_process()
    else:
        unit = "[Unit]\nDescription=AvatarX: the agent's 3D page\nAfter=network-online.target\n\n[Service]\n"
        unit += f"Environment=AVATARX_CONFIG={cfg}\nExecStart={p['bin']} serve\nRestart=on-failure\nRestartSec=3\nUMask=0077\n"
        if mode == "system":
            unit += ("User=avatarx\nGroup=avatarx\nProtectSystem=strict\nProtectHome=true\nPrivateTmp=true\n"
                     f"NoNewPrivileges=true\nReadWritePaths={p['data']}\n\n[Install]\nWantedBy=multi-user.target\n")
        else:
            unit += "\n[Install]\nWantedBy=default.target\n"
        p["unit"].parent.mkdir(parents=True, exist_ok=True)
        p["unit"].write_text(unit)
        ctl = ["systemctl"] + (["--user"] if mode == "user" else [])
        subprocess.run(ctl + ["daemon-reload"], check=True)
        subprocess.run(ctl + ["enable", "avatarx"], capture_output=True, check=True)
        subprocess.run(ctl + ["restart", "avatarx"], check=True)
        if mode == "user" and shutil.which("loginctl"):
            subprocess.run(["loginctl", "enable-linger"], capture_output=True)  # keep running with nobody logged in

    # Hermes.
    values = {"API_SERVER_ENABLED": "true", "API_SERVER_KEY": key, "API_SERVER_PORT": str(api_port), "AVATARX_URL": url, "AVATARX_KEY": ak.stdout.strip()}
    if url.startswith("https"):
        values["AVATARX_CERT"] = str(p["data"] / "tls-cert.pem")
    if not shared:
        values["TRELLIS_API_SERVER_IS_OPERATOR"] = "1"
    _write_env(envf, values)
    _api_server_on(hh / "config.yaml")
    if os.geteuid() == 0:
        os.chown(hh / "config.yaml", owner.st_uid, owner.st_gid)
    if os.environ.get("API_SERVER_ENABLED", "").lower() == "false":
        print("  WARNING   this container sets API_SERVER_ENABLED=false in its environment, and that wins. Change it in your compose file or the page cannot reach the agent.")
    enable = subprocess.run(["hermes", "plugins", "enable", "avatarx"], capture_output=True, text=True)
    if enable.returncode:
        print(f"  WARNING   could not enable the plugin: {(enable.stderr or enable.stdout).strip()[-200:]}")

    # Go, and read it all back.
    restarted = False
    if not args.no_restart:
        restarted, why = _restart_gateway(mode)
        print("  gateway   " + ("restarted" if restarted else f"COULD NOT RESTART: {why}\n            Restart Hermes yourself, or the page cannot reach the agent."))
    ok = _wait(url + "/api/health", 200, 60)
    print(f"  page      {'up' if ok else 'NOT answering'} at {url}")
    st = {}
    if ok:
        st = json.loads(_get(url + "/api/status")[1] or b"{}")
        print(f"  password  {'yes' if st.get('has_password') else 'NONE: run hermes avatarx password'}")
        print(f"  voice     {'on' if st.get('voice') else 'off (chat only)'}")
    api = False
    if restarted:
        # The restart is only a signal: the old gateway can answer for some seconds yet. See it go first.
        models = f"http://127.0.0.1:{api_port}/v1/models"
        _wait(models, 0, 20)
        api = _wait(models, 200, 90, {"Authorization": f"Bearer {key}"})
        print(f"  agent     {'answering' if api else 'NOT answering'} on 127.0.0.1:{api_port}")
    if shared:
        print("  NOTE      API_SERVER_KEY was already set, so another program may hold it. The page therefore counts as content, not as you. To change that: hermes avatarx setup --own-api-key")
    guard = hh / "plugins" / "trellis-platform" / "plugin.yaml"
    if guard.exists() and re.search(r"(?m)^version:\s*0\.(?:[0-6]\.|7\.[0-3]\b)", guard.read_text()):
        print("  NOTE      the Trellis plugin is older than 0.7.4: until it is updated the page counts as content, not as you.")
    print(f"\nOpen {url}")
    if url.startswith("https"):
        print("The certificate is this machine's own, so a browser warns once. The Android app finds this agent on your network and asks you to confirm it once.")
        if os.path.exists("/.dockerenv"):
            print(f"In a container: publish the port (-p {url.rsplit(':', 1)[1]}:{url.rsplit(':', 1)[1]}), or use host networking.")
    else:
        print(f"From another machine: ssh -N -L {url.rsplit(':', 1)[1]}:127.0.0.1:{url.rsplit(':', 1)[1]} THIS_MACHINE, then open that address there.")
    print("Whoever logs in acts as you, with this agent's tools. Keep the page on your own network.")
    print("A new page has no body yet: upload a .vrm in Settings, or with the Bots & Borgs store plugin ask the agent to wear one.")
    return 0 if ok and st.get("has_password") and (api or args.no_restart) else 1


def _password(args) -> int:
    found = _installed()
    if not found:
        raise SystemExit("not set up yet. Run: hermes avatarx setup")
    mode, p = found
    return _run_bin(mode, p, "password").returncode


def _status(args) -> int:
    found = _installed()
    if not found:
        print("avatarx: not set up yet. Run: hermes avatarx setup")
        return 1
    mode, p = found
    url = _url(p["etc"] / "config.toml")
    code, body = _get(url + "/api/status")
    if code != 200:
        print(f"avatarx: the page at {url} is not answering ({mode} install)")
        return 1
    s = json.loads(body)
    print(f"{s.get('agent')}: {url} ({mode} install), version {s.get('version')}, password {'set' if s.get('has_password') else 'NOT SET: run hermes avatarx password'}, voice {'on' if s.get('voice') else 'off'}")
    return 0 if s.get("has_password") else 1
