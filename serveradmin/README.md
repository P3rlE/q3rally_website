# Q3Rally Server Admin

Server Admin is an SSH-accessible dashboard for existing Linux systemd Dedicated Servers. It shows service health, the current map and mode, the player roster, recent service logs and Ladder upload events. Game data and Ladder credentials stay with the existing game services.

## Discover existing game servers

On the Linux host, download this directory and run the setup assistant from it. It uses sudo and iproute2's `ss` to match running dedicated processes to their IPv4 game ports. It checks which instances answer on loopback and which have the unit, paths, game version and editable rotation required for maintenance.

```bash
sudo python3 setup.py --operator operator
```

The preflight prints the instances it found and any reason that an instance only qualifies for monitoring. For example, to generate config files and enable maintenance for the discovered game on UDP port 27960, use the following commands.

```bash
sudo python3 setup.py --operator operator --manage 27960 --output ./generated
sudo bash install.sh operator generated/instances.json generated/managed.json
```

Review the generated JSON before running the installer. Repeat `--manage PORT` for each game you want to manage. Other detected servers stay in monitoring. Leave out `--manage` to generate only `instances.json`. Use a new output directory so existing configuration files stay intact. The assistant checks the local operator account. OpenSSH forwarding still needs to be allowed for that login.

## Install on your server

The host needs systemd with journald, Python 3.9 or later and OpenSSH with stream-local forwarding enabled. Game instances must answer the normal status queries on local IPv4 loopback. Copy this directory to the host and make a copy of `instances.example.json`. Set a display name and local UDP port for each instance. Set its systemd service unit to show service state, logs and Ladder uploads. Leave out `unit` for a server monitored through UDP only. Then run the installer as an administrator with the existing SSH account that should be able to open the dashboard.

```bash
sudo bash install.sh operator instances.json
```

The installer assigns the web socket to that SSH account with mode `0600`. The app runs under a dedicated non-login account with journal read access. Its HTTP endpoints are limited to the specified units and it accepts only a local browser hostname. The web service is socket activated. Use the same installer to update it.

## Enable maintenance for a game instance

Use `managed.example.json` as a starting point. Only list instances that operators should be able to change. Each must also appear in `instances.json` with the same unit and UDP port. The game must use a systemd unit named `q3rally-<name>.service`, keep its state in `/var/lib/q3rally-<name>`, load `baseq3r/rollout.cfg` at startup, and ship its base assets in the named `/opt` release directory. The supplied profile enables Racing / DM and Drag Race / Autoball on the two official v0.9 units. The v0.8.5 servers can remain in the monitoring configuration.

```bash
sudo bash install.sh operator instances.json managed.json
```

The installer keeps the SSH socket permissions and adds a root-only console FIFO for each managed unit. The game reads the FIFO on its next restart. Installing dashboard maintenance does not restart the games. The maintenance service accepts a fixed set of actions from the dashboard's private socket. Game RCON configuration stays with the game. Existing binary and Ladder overrides remain in place.

## Manage a game instance

- **Map rotation** shows the order, map, game mode, match limits and minimum player count. The map list comes from installed BSPs and their game-mode metadata. Existing entries for installed maps are kept when arena metadata is missing. Drag Race opens with both lanes empty of bots. Save writes the next startup rotation and keeps a copy of the preceding configuration in the root-owned `/var/lib/q3rally-serveradmin` directory. Reload rotation if someone else saved first.
- **Rotation history** compares the current saved rotation with the latest 20 readable backups for that server. Restoring saves only the chosen rotation entries and retains the current settings above the rotation. The previous rotation is backed up as part of the restore. The game loads the restored rotation on its next restart.
- **Scheduled restarts** can run once or repeat weekly at the same local time. Weekly plans use the time zone captured from the browser and the host's time zone database. A local time skipped by the spring clock change moves forward by the offset change for that occurrence. The host checks about every 15 seconds. It attempts an in-game warning within five minutes of the planned time if players are connected, and another when the restart becomes due and players are still present. Warnings use the game console, which attaches on the first game restart after installation.
- **Restart safety** waits while human players are present, occupancy is uncertain or the game is offline. Cancel a waiting restart from the dashboard. The queue stays on the host when the browser or SSH tunnel closes. A new service invocation and a game-port answer confirm completion. A failed restart pauses the plan for investigation. A completed weekly restart schedules the next future occurrence.
- **Player controls** show console slots after the game has picked up its console FIFO. Refresh the list, confirm a kick, or add an installed bot with a skill from 1 to 5. The game can refill bots to meet its current minimum player setting. Raw console status, including player addresses, is available in the host journal to operators with journal access. The dashboard hides the raw address rows.
- The SSH account that owns the dashboard socket can use every enabled action. Give it only to operators who should have that access.

## Connect

On the computer where you want to open the dashboard, leave this SSH session running. Replace `operator@your-server` with your own SSH login.

```text
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8787:/run/q3rally-serveradmin/admin.sock operator@your-server
```

Open [http://127.0.0.1:8787/serveradmin/](http://127.0.0.1:8787/serveradmin/) in your browser. If local port 8787 is already in use, use another local port in both places. OpenSSH needs permission for local stream forwarding on the server. An SSH sandbox that sets `DisableForwarding` overrides that permission.

## Reading the dashboard

- **Online** means the service is active and the game answered a UDP query. A running process without a reply is shown separately.
- **Online · UDP** means a server without a configured service unit answered its game-port query. These instances show game status and players.
- The game reports human and bot counts for public slots. The roster comes from the status response, which can include reserved slots. Counts may differ briefly as players connect.
- Logs and upload history depend on the host's journal retention. The latest success is the last acceptance recorded by the game server. The dashboard warns after two consecutive failed attempts or a dropped upload among the recent journal events. It shows the latest error and HTTP code when available. A successful upload clears the warning. View the public Ladder separately to confirm that the result appears in rankings.
- Status refreshes every 15 seconds while the dashboard is visible.

400/403 responses through a reverse proxy usually indicate that the app was reached with a non-local browser hostname. The public website route is an access and installation guide.
