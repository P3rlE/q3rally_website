#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || $EUID != 0 ]]; then
    echo "Usage: sudo bash install.sh SSH_ACCOUNT INSTANCES_JSON [MANAGED_JSON]" >&2
    exit 2
fi

operator=$1
config=$2
source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
socket=q3rally-serveradmin.socket
service=q3rally-serveradmin.service
install_dir=/opt/q3rally-serveradmin
config_dir=/etc/q3rally-serveradmin
[[ "$operator" =~ ^[A-Za-z_][A-Za-z0-9._-]*$ ]] && id "$operator" >/dev/null
getent group systemd-journal >/dev/null
python3 "$source_dir/app.py" --check-config "$config"
managed=${3:-}
if [[ -z "$managed" && -f "$config_dir/managed.json" ]]; then
    managed=$config_dir/managed.json
fi
if [[ -n "$managed" ]]; then
    python3 "$source_dir/control.py" --config "$managed" --check-config "$config"
fi
if ! id q3rally-serveradmin >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin q3rally-serveradmin
fi

backup=$(mktemp -d /var/backups/q3rally-serveradmin.XXXXXXXX)
for file in "$config_dir/instances.json" "$config_dir/managed.json" "/etc/systemd/system/$socket" "/etc/systemd/system/$service"; do
    if [[ -f "$file" ]]; then cp -a -- "$file" "$backup/"; fi
done

install -d -m 0755 "$install_dir/static" "$config_dir"
install -m 0644 "$source_dir/app.py" "$install_dir/app.py"
install -m 0644 "$source_dir/static/index.html" "$source_dir/static/dashboard.js" \
    "$source_dir/static/dashboard.css" "$source_dir/static/maintenance.js" "$install_dir/static/"
if [[ ! "$config" -ef "$config_dir/instances.json" ]]; then
    install -m 0644 "$config" "$config_dir/instances.json"
fi
if [[ -n "$managed" ]]; then
    bash "$source_dir/install-management.sh" "$source_dir" "$managed" "$backup"
fi
install -m 0644 "$source_dir/$service" "/etc/systemd/system/$service"
sed "s/@OPERATOR@/$operator/" "$source_dir/$socket" > "$backup/socket.new"
install -m 0644 "$backup/socket.new" "/etc/systemd/system/$socket"
systemd-analyze verify "/etc/systemd/system/$socket" "/etc/systemd/system/$service"

# Restart only the dashboard. The game console drop-ins attach on the next
# restart of their respective game service.
systemctl daemon-reload
systemctl stop "$service"
systemctl enable "$socket"
systemctl restart "$socket"

[[ "$(stat -c '%U %a' /run/q3rally-serveradmin/admin.sock)" == "$operator 600" ]]
printf 'Q3Rally Server Admin socket ready for %s. Backups: %s\n' "$operator" "$backup"
