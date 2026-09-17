# Moving an install from /opt/auto to /opt/steadyfire

Before 0.4.0-alpha, installs went to `/opt/auto` and ran as `auto-server`. Those releases were never public — this is for the owner's own boxes. An install that old cannot update itself to the new name: its `update.sh` looks for an `auto-*.tar.gz` that no longer exists, prints `No auto-*.tar.gz asset`, and then — a bug fixed in 0.4.0 — says `Already up to date`. So it has to be moved once, by hand. Your settings, database, certificates and paired Matter devices all come with it.

```bash
# 1. Stop the old services. Matter's data must not change while it is copied.
sudo systemctl disable --now auto-server matterjs-server

# 2. Copy your settings, database, certificates and Matter network across,
#    and point the copied config.json at the new folder.
sudo mkdir -p /opt/steadyfire
sudo cp -a /opt/auto/config.json /opt/auto/.env /opt/steadyfire/
sudo cp -a /opt/auto/data /opt/auto/certs /opt/auto/matter_data /opt/steadyfire/
sudo sed -i 's#"/opt/auto#"/opt/steadyfire#g' /opt/steadyfire/config.json

# 3. Install. It keeps the files you just copied, and starts the new services.
#    While the repository is private, download install.sh from the release page
#    with `gh release download v0.4.0-alpha -p install.sh` and run it as
#    `sudo GITHUB_TOKEN=<token> bash install.sh` instead of the curl below.
curl -fsSL https://github.com/lsteere/SteadyFire/releases/latest/download/install.sh -o install.sh
sudo bash install.sh

# 4. Remove the old service and its permissions file.
sudo rm /etc/systemd/system/auto-server.service /etc/sudoers.d/auto
sudo systemctl daemon-reload
```

If you set up text-to-speech, copy the voices and re-run its setup. Don't copy `piper-venv` — it has the old folder built into it, and the setup rebuilds it:

```bash
sudo systemctl stop piper-tts
sudo cp -a /opt/auto/voices /opt/steadyfire/
sudo bash /opt/steadyfire/current/deploy/setup-tts.sh
```

If you added your own overrides under `/etc/systemd/system/auto-server.service.d/`, move that folder to `steadyfire-server.service.d/` and run `sudo systemctl daemon-reload`. If you installed with `--prefix`, use your folder in place of `/opt/auto`.

Once everything works — devices respond, you can log in — delete the old folder: `sudo rm -rf /opt/auto`.
