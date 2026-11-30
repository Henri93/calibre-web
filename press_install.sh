#!/bin/sh
# Switch a systemd-managed Calibre-Web (pip or source install) to this checkout, keeping
# every account, shelf, read state, setting and the Calibre library exactly as they are.
#
#   ./press_install.sh                 install / update, migrate, restart
#   ./press_install.sh --check         only report what would be migrated (changes nothing)
#   ./press_install.sh --uninstall     back to the previous installation (data stays as it is now)
#
# Options:  --service NAME   systemd unit            (default: calibre-web)
#           --config DIR     settings directory      (default: ~/.calibre-web or $CALIBRE_DBPATH)
#           --keep-theme     do not switch the instance to the Press theme
#           --restore-backup with --uninstall: also put back the settings backup taken before
#                            the migration (discards changes made since then)
#
# The previous installation is left untouched: this checkout gets its own virtualenv and is
# activated through a systemd drop-in, so going back is removing that drop-in.
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SERVICE=calibre-web
CONFIG=${CALIBRE_DBPATH:-$HOME/.calibre-web}
THEME=press
MODE=install
RESTORE=no

while [ $# -gt 0 ]; do
    case "$1" in
        --service) SERVICE=$2; shift ;;
        --config) CONFIG=$2; shift ;;
        --keep-theme) THEME=keep ;;
        --restore-backup) RESTORE=yes ;;
        --check) MODE=check ;;
        --uninstall) MODE=uninstall ;;
        -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

DROPIN_DIR=/etc/systemd/system/$SERVICE.service.d
DROPIN=$DROPIN_DIR/press.conf
VENV=$HERE/venv
SUDO=
[ "$(id -u)" -eq 0 ] || SUDO=sudo

step() { printf '\n\033[1m%s\033[0m\n' "$*"; }

if [ "$MODE" = check ]; then
    exec python3 "$HERE/press_migrate.py" inspect --config "$CONFIG"
fi

if ! systemctl cat "$SERVICE.service" >/dev/null 2>&1; then
    echo "systemd unit '$SERVICE' not found; pass --service NAME." >&2
    echo "Without systemd: stop Calibre-Web, run 'python3 press_migrate.py migrate --config DIR'," >&2
    echo "then start 'CALIBRE_DBPATH=DIR python3 cps.py' from this checkout." >&2
    exit 1
fi

if [ "$MODE" = uninstall ]; then
    step "Stopping $SERVICE"
    $SUDO systemctl stop "$SERVICE"
    if [ "$RESTORE" = yes ]; then
        step "Restoring the settings backup taken before the migration"
        python3 "$HERE/press_migrate.py" rollback --config "$CONFIG"
    else
        # the stock themes know nothing about Press; hand the instance back on the standard theme
        python3 "$HERE/press_migrate.py" reset-theme --config "$CONFIG"
    fi
    step "Removing the drop-in and starting the previous installation"
    $SUDO rm -f "$DROPIN"
    $SUDO systemctl daemon-reload
    $SUDO systemctl start "$SERVICE"
    systemctl --no-pager --lines=0 status "$SERVICE" || true
    exit 0
fi

# the command line of the installation that is being replaced (ignoring an earlier drop-in of ours)
OLD_EXEC=$(systemctl cat "$SERVICE.service" | grep -v "$HERE" | sed -n 's/^ExecStart=\(..*\)$/\1/p' | tail -n 1)
OLD_BIN=${OLD_EXEC%% *}
OLD_ARGS=
case "$OLD_EXEC" in *" "*) OLD_ARGS=${OLD_EXEC#* } ;; esac
# "python cps.py -x" style command lines: the script is not an argument to carry over
case "$OLD_ARGS" in *cps.py*) OLD_ARGS=$(printf '%s' "$OLD_ARGS" | sed 's/^[^ ]*cps\.py *//') ;; esac
OLD_PIP=$(dirname "$OLD_BIN")/pip

step "1/4  Python environment in $VENV (the running service keeps serving meanwhile)"
[ -x "$VENV/bin/python" ] || python3 -m venv "$VENV"
# small boards have little memory: install at lowest priority, from wheels, without pip's cache
GENTLE=
command -v nice >/dev/null 2>&1 && GENTLE="nice -n 19"
command -v ionice >/dev/null 2>&1 && GENTLE="$GENTLE ionice -c 3"
PIP="$GENTLE $VENV/bin/pip install --quiet --no-cache-dir --prefer-binary --disable-pip-version-check"
$PIP -r "$HERE/requirements.txt"
# optional features (Kobo sync, metadata providers, LDAP, ...) follow the old installation
if [ -x "$OLD_PIP" ] && [ "$OLD_PIP" != "$VENV/bin/pip" ]; then
    "$OLD_PIP" list --format=freeze 2>/dev/null | sed 's/==.*//' | tr 'A-Z_' 'a-z-' > "$VENV/.old-packages"
    grep -v '^ *#' "$HERE/optional-requirements.txt" | grep -v '^ *$' | while IFS= read -r requirement; do
        name=$(printf '%s' "$requirement" | sed 's/[<>=!~;[ ].*//' | tr 'A-Z_' 'a-z-')
        if grep -qx "$name" "$VENV/.old-packages"; then
            $PIP "$requirement" || echo "  (optional package $name could not be installed)"
        fi
    done
fi
"$VENV/bin/python" -c "import sys; sys.path.insert(0, '$HERE'); import cps" >/dev/null
echo "  ready"

step "2/4  Stopping $SERVICE"
$SUDO systemctl stop "$SERVICE"

step "3/4  Migrating accounts and settings in $CONFIG"
if ! "$VENV/bin/python" "$HERE/press_migrate.py" migrate --config "$CONFIG" --theme "$THEME"; then
    echo "Migration failed; nothing was switched. Starting the previous installation again." >&2
    $SUDO systemctl start "$SERVICE"
    exit 1
fi

step "4/4  Pointing $SERVICE at this checkout"
$SUDO mkdir -p "$DROPIN_DIR"
printf '[Service]\nEnvironment=CALIBRE_DBPATH=%s\nExecStart=\nExecStart=%s %s %s\n' \
    "$CONFIG" "$VENV/bin/python" "$HERE/cps.py" "$OLD_ARGS" | $SUDO tee "$DROPIN" >/dev/null
$SUDO systemctl daemon-reload
$SUDO systemctl start "$SERVICE"
sleep 5
if systemctl is-active --quiet "$SERVICE"; then
    echo "  $SERVICE is running from $HERE"
    echo "  Undo at any time with: $0 --uninstall"
else
    echo "  $SERVICE did not start; see: journalctl -u $SERVICE -n 50" >&2
    exit 1
fi
