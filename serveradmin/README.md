# Q3Rally Server Admin

Server Admin is a read-only dashboard for existing Linux systemd Dedicated Servers. It shows service health, the current map and mode, the player roster, recent service logs and Ladder upload events. Game data and Ladder credentials stay with the existing game services.

## Install on your server

The host needs systemd with journald, Python 3.9 or later and OpenSSH with stream-local forwarding enabled. Game instances must answer the normal status queries on local IPv4 loopback. Copy this directory to the host and make a copy of `instances.example.json`. Set a display name and local UDP port for each instance. Set its systemd service unit to show service state, logs and Ladder uploads. Leave out `unit` for a server monitored through UDP only. Then run the installer as an administrator with the existing SSH account that should be able to open the dashboard.

```bash
sudo bash install.sh operator instances.json
```

The installer assigns the web socket to that SSH account with mode `0600`. The app runs under a dedicated non-login account with journal read access. Its HTTP endpoints are limited to the specified units and it accepts only a local browser hostname. The web service is socket activated. Use the same installer to update it.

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
- Logs and upload history depend on the host's journal retention. The latest success is the last acceptance recorded by the game server. View the public Ladder separately to confirm that the result appears in rankings.
- Status refreshes every 15 seconds while the dashboard is visible.

400/403 responses through a reverse proxy usually indicate that the app was reached with a non-local browser hostname. The public website route is an access and installation guide.
