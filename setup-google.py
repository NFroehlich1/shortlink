"""Import a Google web client for the local Spring profile without printing credentials."""
import argparse
import json
import os
from pathlib import Path

callback = "http://localhost:8080/login/oauth2/code/google"
config = Path(__file__).resolve().parent / ".secrets" / "config"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("download", type=Path, help="Web application JSON downloaded from Google Auth Platform")
parser.add_argument("--project", help="Expected Google Cloud project ID")
args = parser.parse_args()
if not config.is_dir():
    parser.error("Run ./setup-local.sh first.")
try:
    web = json.loads(args.download.read_bytes())["web"]
    client_id, secret = web["client_id"], web["client_secret"]
    redirects = web["redirect_uris"]
    project = web["project_id"]
except (ValueError, OSError, KeyError, TypeError):
    parser.error("Choose a readable Google web client JSON file with a redirect URI.")
if args.project and args.project != project:
    parser.error("The download belongs to another Google Cloud project.")
if not isinstance(redirects, list) or callback not in redirects:
    parser.error(f"Register {callback} and download the client again.")
if not (isinstance(client_id, str) and client_id.endswith(".apps.googleusercontent.com")
        and isinstance(secret, str) and secret.strip()):
    parser.error("Missing Google client ID or secret.")

# Write the enable flag (client ID) last. Never replace an existing client.
os.umask(0o077)
files = {"client-secret": secret, "client-id": client_id}
created = []
try:
    for name, value in files.items():
        path = config / ("app.google." + name)
        with path.open("x", encoding="utf-8") as output:
            created.append(path)
            output.write(value)
except (OSError, KeyboardInterrupt):
    for path in created:
        path.unlink(missing_ok=True)
    parser.error("Could not install the client. Check for existing app.google.* files and directory permissions.")
print("Google login configured. Restart the application with the local profile.")
