#!/usr/bin/env bash
# Called by install.sh after validating the monitoring and maintenance configuration.
set -euo pipefail

source_dir=$1
managed=$2
backup=$3
install_dir=/opt/q3rally-serveradmin
state=/var/lib/q3rally-serveradmin
units=/etc/systemd/system
config_dir=/etc/q3rally-serveradmin

install -d -o root -g root -m 0700 "$state"
exec 9>>/run/lock/q3rally-v09-dedicated.lock
flock -x 9

if [[ ! -s "$state/roster.key" ]]; then
    (umask 077; head -c 32 /dev/urandom > "$state/roster.key")
fi

install -m 0644 "$source_dir/control.py" "$install_dir/control.py"
if [[ ! "$managed" -ef "$config_dir/managed.json" ]]; then
    install -m 0600 "$managed" "$config_dir/managed.json"
fi
control_units=(
    q3rally-serveradmin-control.socket
    q3rally-serveradmin-control@.service
    q3rally-serveradmin-console@.service
    q3rally-serveradmin-restarts.service
    q3rally-serveradmin-restarts.timer
)
for unit in "${control_units[@]}"; do
    if [[ -f "$units/$unit" ]]; then cp -a -- "$units/$unit" "$backup/"; fi
    install -m 0644 "$source_dir/$unit" "$units/$unit"
done

mapfile -t games < <(python3 -c 'import json, sys; print("\n".join(x["state"] for x in json.load(open(sys.argv[1]))))' "$managed")
consoles=()
for game in "${games[@]}"; do
    console=$game-console.socket
    dropin=$units/$game.service.d/90-q3rally-serveradmin-console.conf
    if [[ -f "$dropin" ]]; then cp -a -- "$dropin" "$backup/$game-console.conf"; fi
    if [[ -f "$units/$console" ]]; then cp -a -- "$units/$console" "$backup/"; fi
    install -d -m 0755 "$units/$game.service.d"
    cat > "$backup/$console.new" <<EOF
[Unit]
Description=Local console for $game

[Socket]
ListenFIFO=/run/q3rally-serveradmin/$game.fifo
FileDescriptorName=q3rally-console
Service=q3rally-serveradmin-console@$game.service
SocketMode=0600
DirectoryMode=0755
RemoveOnStop=yes
EOF
    cat > "$backup/$game-console.conf.new" <<EOF
[Service]
Sockets=$console
StandardInput=fd:q3rally-console
StandardOutput=journal
StandardError=journal
EOF
    install -m 0644 "$backup/$console.new" "$units/$console"
    install -m 0644 "$backup/$game-console.conf.new" "$dropin"
    consoles+=("$console")
done

systemd-analyze verify "${control_units[@]/#/$units/}" "${consoles[@]/#/$units/}"
systemctl daemon-reload
systemctl start "${consoles[@]}" q3rally-serveradmin-control.socket
systemctl enable --now q3rally-serveradmin-restarts.timer
printf 'Maintenance is ready. Each game console attaches at its next restart.\n'
