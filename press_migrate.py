#!/usr/bin/env python3
# -*- coding: utf-8 -*-

#  This file is part of the Calibre-Web (https://github.com/janeczku/calibre-web)
#    Copyright (C) 2026
#
#  This program is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful,
#  but WITHOUT ANY WARRANTY; without even the implied warranty of
#  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
#  GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License
#  along with this program. If not, see <http://www.gnu.org/licenses/>.

"""Move an existing Calibre-Web installation to this fork without losing anything.

Accounts, shelves, read states, Kobo sync state and settings live in the settings
directory (app.db, gdrive.db, .key and a few optional files); book metadata lives in
the Calibre library (metadata.db). This fork keeps both formats, so "migration" means:
take a verified backup, let this version upgrade the app.db schema, and prove that
every account and every piece of user data is still there, and that the library was
not touched.

    press_migrate.py inspect   [--config DIR]            read-only report
    press_migrate.py backup    [--config DIR]            verified snapshot
    press_migrate.py migrate   [--config DIR] [--theme press|keep]
    press_migrate.py rollback  [--config DIR] [--backup DIR]
    press_migrate.py reset-theme [--config DIR]          leave the Press theme before going back

Stop Calibre-Web before `migrate` and `rollback`. Only the Python standard library is
needed, except for `migrate`, which runs this checkout's own schema upgrade and
therefore needs its requirements installed.
"""

import argparse
import datetime
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PRESS_THEME_ID = 3

# files of the settings directory that belong to an installation
DATABASES = ("app.db", "gdrive.db")
PLAIN_FILES = (".key", "client_secrets.json", "gmail.json", "settings.yaml", "gdrive_credentials")

# tables whose rows are user data: they have to come out of the upgrade exactly as they went in
USER_TABLES = ("user", "shelf", "book_shelf_link", "book_read_link", "bookmark", "archived_book",
               "downloads", "registration", "kobo_reading_state", "kobo_bookmark", "kobo_statistics",
               "kobo_synced_books", "kobo_sync_status", "shelf_archive", "oauthProvider", "flask_dance_oauth")


class MigrationError(Exception):
    pass


def say(text=""):
    print(text, flush=True)


def default_config_dir():
    if os.environ.get("CALIBRE_DBPATH"):
        return os.environ["CALIBRE_DBPATH"]
    home = os.path.join(os.path.expanduser("~"), ".calibre-web")
    if os.path.isfile(os.path.join(home, "app.db")):
        return home
    return HERE


def connect(path, readonly=True):
    if readonly:
        return sqlite3.connect("file:{}?mode=ro".format(path.replace("?", "%3f")), uri=True)
    return sqlite3.connect(path)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def integrity(path):
    con = connect(path)
    try:
        return con.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        con.close()


def fingerprint(path):
    """Row count, column list and content hash of every table of a database."""
    con = connect(path)
    result = {}
    try:
        tables = [row[0] for row in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        for table in tables:
            columns = [row[1] for row in con.execute('PRAGMA table_info("{}")'.format(table))]
            result[table] = {"rows": con.execute('SELECT count(*) FROM "{}"'.format(table)).fetchone()[0],
                             "columns": columns,
                             "hash": table_hash(con, table, columns)}
    finally:
        con.close()
    return result


def table_hash(con, table, columns):
    digest = hashlib.sha256()
    if not columns:
        return digest.hexdigest()
    quoted = ", ".join('"{}"'.format(column) for column in columns)
    for row in con.execute('SELECT {0} FROM "{1}" ORDER BY {0}'.format(quoted, table)):
        digest.update(repr(row).encode("utf-8", "backslashreplace"))
    return digest.hexdigest()


def compare(before, after_path):
    """Check an upgraded app.db against the fingerprint taken before the upgrade.

    Returns (problems, notes). Every table and column that existed before has to exist afterwards,
    and the old columns of the user-data tables have to hold exactly the same content.
    """
    problems, notes = [], []
    con = connect(after_path)
    try:
        after = fingerprint(after_path)
        for table, old in before.items():
            new = after.get(table)
            if new is None:
                problems.append("table '{}' disappeared".format(table))
                continue
            missing = [column for column in old["columns"] if column not in new["columns"]]
            if missing:
                problems.append("table '{}' lost columns: {}".format(table, ", ".join(missing)))
                continue
            same = table_hash(con, table, old["columns"]) == old["hash"]
            if table in USER_TABLES:
                if new["rows"] != old["rows"]:
                    problems.append("table '{}' had {} rows, now {}".format(table, old["rows"], new["rows"]))
                elif not same:
                    problems.append("content of table '{}' changed".format(table))
            elif new["rows"] < old["rows"]:
                problems.append("table '{}' had {} rows, now {}".format(table, old["rows"], new["rows"]))
            elif not same:
                notes.append("'{}' was updated by the schema upgrade".format(table))
            added = [column for column in new["columns"] if column not in old["columns"]]
            if added:
                notes.append("'{}' gained columns: {}".format(table, ", ".join(added)))
        for table in after:
            if table not in before:
                notes.append("new table '{}'".format(table))
    finally:
        con.close()
    return problems, notes


def library_path(app_db):
    con = connect(app_db)
    try:
        row = con.execute("SELECT config_calibre_dir FROM settings").fetchone()
        return row[0] if row else None
    except sqlite3.Error:
        return None
    finally:
        con.close()


def summary(config_dir):
    app_db = os.path.join(config_dir, "app.db")
    if not os.path.isfile(app_db):
        raise MigrationError("no app.db in {} - pass the settings directory with --config".format(config_dir))
    info = {"config_dir": config_dir, "files": {}, "counts": {}, "library": None}
    for name in DATABASES + PLAIN_FILES:
        path = os.path.join(config_dir, name)
        if os.path.exists(path):
            info["files"][name] = os.path.getsize(path) if os.path.isfile(path) else "directory"
    con = connect(app_db)
    try:
        for label, query in (("users", "SELECT count(*) FROM user WHERE name != 'Guest'"),
                             ("shelves", "SELECT count(*) FROM shelf"),
                             ("books on shelves", "SELECT count(*) FROM book_shelf_link"),
                             ("read / reading states", "SELECT count(*) FROM book_read_link"),
                             ("reader bookmarks", "SELECT count(*) FROM bookmark"),
                             ("archived books", "SELECT count(*) FROM archived_book"),
                             ("download records", "SELECT count(*) FROM downloads"),
                             ("kobo sync records", "SELECT count(*) FROM kobo_synced_books")):
            try:
                info["counts"][label] = con.execute(query).fetchone()[0]
            except sqlite3.Error:
                info["counts"][label] = "-"
        try:
            info["users"] = [row[0] for row in con.execute("SELECT name FROM user ORDER BY id")]
            info["theme"] = con.execute("SELECT config_theme FROM settings").fetchone()[0]
        except sqlite3.Error:
            info["users"], info["theme"] = [], None
    finally:
        con.close()
    library = library_path(app_db)
    if library:
        metadata = os.path.join(library, "metadata.db")
        info["library"] = {"path": library, "found": os.path.isfile(metadata)}
        if info["library"]["found"]:
            con = connect(metadata)
            try:
                info["library"]["books"] = con.execute("SELECT count(*) FROM books").fetchone()[0]
                info["library"]["authors"] = con.execute("SELECT count(*) FROM authors").fetchone()[0]
                info["library"]["custom columns"] = con.execute("SELECT count(*) FROM custom_columns").fetchone()[0]
            finally:
                con.close()
    return info


def report(info):
    say("Settings directory: {}".format(info["config_dir"]))
    for name, size in info["files"].items():
        say("  {:<22} {}".format(name, size if isinstance(size, str) else "{:,} bytes".format(size)))
    if ".key" not in info["files"]:
        say("  (no .key file: stored mail/LDAP passwords will have to be entered again)")
    say("Accounts: {}".format(", ".join(info.get("users") or ["-"])))
    for label, count in info["counts"].items():
        say("  {:<22} {}".format(label, count))
    library = info["library"]
    if not library:
        say("Calibre library: not configured")
    elif not library["found"]:
        say("Calibre library: {} (metadata.db not reachable from here)".format(library["path"]))
    else:
        say("Calibre library: {}".format(library["path"]))
        for label in ("books", "authors", "custom columns"):
            say("  {:<22} {}".format(label, library[label]))


def check_integrity(config_dir, with_library=True):
    paths = [os.path.join(config_dir, name) for name in DATABASES]
    library = library_path(os.path.join(config_dir, "app.db"))
    if with_library and library:
        paths.append(os.path.join(library, "metadata.db"))
    for path in paths:
        if os.path.isfile(path):
            result = integrity(path)
            say("  integrity {:<12} {}".format(os.path.basename(path), result))
            if result != "ok":
                raise MigrationError("{} failed its integrity check: {}".format(path, result))


def backup(config_dir, target=None):
    """Snapshot of the settings directory and of metadata.db, verified after writing."""
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    target = target or os.path.join(config_dir, "backups", "press-" + stamp)
    os.makedirs(target, exist_ok=False)
    manifest = {"created": stamp, "config_dir": config_dir, "files": {}}

    def snapshot(source, name):
        # the SQLite backup API gives a consistent copy even if something still has the file open
        destination = os.path.join(target, name)
        src, dst = connect(source), sqlite3.connect(destination)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        if integrity(destination) != "ok":
            raise MigrationError("backup of {} is not a valid database".format(source))
        manifest["files"][name] = {"sha256": sha256(destination), "source": source}

    for name in DATABASES:
        source = os.path.join(config_dir, name)
        if os.path.isfile(source):
            snapshot(source, name)
    for name in PLAIN_FILES:
        source = os.path.join(config_dir, name)
        if os.path.isfile(source):
            shutil.copy2(source, os.path.join(target, name))
            manifest["files"][name] = {"sha256": sha256(os.path.join(target, name)), "source": source}
        elif os.path.isdir(source):
            shutil.copytree(source, os.path.join(target, name))
            manifest["files"][name] = {"source": source}
    library = library_path(os.path.join(config_dir, "app.db"))
    if library and os.path.isfile(os.path.join(library, "metadata.db")):
        snapshot(os.path.join(library, "metadata.db"), "metadata.db")
    manifest["fingerprint"] = fingerprint(os.path.join(target, "app.db"))
    with open(os.path.join(target, "manifest.json"), "w") as handle:
        json.dump(manifest, handle, indent=1)
    say("Backup written to {}".format(target))
    return target


UPGRADE = """
import os, sys
sys.path.insert(0, {here!r})
sys.argv = ["cps", "-p", {app_db!r}, "-g", {gdrive!r}]
from cps import cli_param, ub, config_sql
cli_param.init()
ub.init_db(cli_param.settings_path)
key, error = config_sql.get_encryption_key(os.path.dirname(cli_param.settings_path))
config_sql.load_configuration(ub.session, key)
ub.session.commit()
ub.session.close()
"""


def upgrade_schema(config_dir):
    """Runs this checkout's own start-up schema upgrade on the app.db of config_dir."""
    script = UPGRADE.format(here=HERE, app_db=os.path.join(config_dir, "app.db"),
                            gdrive=os.path.join(config_dir, "gdrive.db"))
    with tempfile.TemporaryDirectory() as scratch:
        result = subprocess.run([sys.executable, "-c", script], cwd=scratch, capture_output=True, text=True,
                                env=dict(os.environ, CALIBRE_DBPATH=config_dir))
    if result.returncode:
        raise MigrationError("schema upgrade failed:\n" + (result.stderr or result.stdout)[-2000:])


def restore(config_dir, backup_dir, with_library=False):
    with open(os.path.join(backup_dir, "manifest.json")) as handle:
        manifest = json.load(handle)
    for name, entry in manifest["files"].items():
        source = os.path.join(backup_dir, name)
        if name == "metadata.db":
            if not with_library:
                continue
            destination = entry["source"]
        else:
            destination = os.path.join(config_dir, name)
        if os.path.isdir(source):
            continue
        if entry.get("sha256") and sha256(source) != entry["sha256"]:
            raise MigrationError("backup file {} does not match its manifest".format(source))
        shutil.copy2(source, destination)
        say("  restored {}".format(destination))


def latest_backup(config_dir):
    root = os.path.join(config_dir, "backups")
    names = sorted(name for name in os.listdir(root) if name.startswith("press-")) if os.path.isdir(root) else []
    if not names:
        raise MigrationError("no backup found in {}".format(root))
    return os.path.join(root, names[-1])


def migrate(config_dir, theme):
    say("== 1/5  What is there")
    report(summary(config_dir))
    check_integrity(config_dir)
    app_db = os.path.join(config_dir, "app.db")
    library = library_path(app_db)
    metadata = os.path.join(library, "metadata.db") if library else None
    metadata_hash = sha256(metadata) if metadata and os.path.isfile(metadata) else None

    say("\n== 2/5  Backup")
    backup_dir = backup(config_dir)
    before = fingerprint(os.path.join(backup_dir, "app.db"))

    say("\n== 3/5  Rehearsal on a copy")
    with tempfile.TemporaryDirectory() as rehearsal:
        for name in DATABASES + PLAIN_FILES:
            source = os.path.join(backup_dir, name)
            if os.path.isfile(source):
                shutil.copy2(source, os.path.join(rehearsal, name))
        upgrade_schema(rehearsal)
        problems, notes = compare(before, os.path.join(rehearsal, "app.db"))
    for note in notes:
        say("  note: " + note)
    if problems:
        raise MigrationError("the rehearsal changed user data, nothing was modified:\n  " + "\n  ".join(problems))
    say("  all accounts and user data identical after the upgrade")

    say("\n== 4/5  Upgrade of the real settings database")
    try:
        upgrade_schema(config_dir)
        problems, _ = compare(before, app_db)
        if problems:
            raise MigrationError("user data changed:\n  " + "\n  ".join(problems))
        if integrity(app_db) != "ok":
            raise MigrationError("app.db failed its integrity check after the upgrade")
    except MigrationError:
        say("  upgrade failed - restoring the backup")
        restore(config_dir, backup_dir)
        raise
    if theme == "press":
        con = connect(app_db, readonly=False)
        try:
            con.execute("UPDATE settings SET config_theme = ?", (PRESS_THEME_ID,))
            con.commit()
        finally:
            con.close()
        say("  theme set to Press")

    say("\n== 5/5  Verification")
    for table in USER_TABLES:
        if table in before:
            say("  {:<22} {:>6} rows  unchanged".format(table, before[table]["rows"]))
    if metadata_hash:
        if sha256(metadata) != metadata_hash:
            raise MigrationError("metadata.db changed during the migration - is Calibre-Web or Calibre still running?")
        say("  metadata.db            byte-identical (the library is never written by the migration)")
    say("\nDone. Start Calibre-Web from this checkout with the same settings directory:")
    say("  CALIBRE_DBPATH={} {} {}".format(config_dir, sys.executable, os.path.join(HERE, "cps.py")))
    say("To go back: stop it, run `press_migrate.py rollback --config {}` and start the old version.".format(config_dir))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("inspect", "backup", "migrate", "rollback", "reset-theme"))
    parser.add_argument("--config", metavar="DIR", help="settings directory holding app.db "
                        "(default: $CALIBRE_DBPATH, ~/.calibre-web or this checkout)")
    parser.add_argument("--theme", choices=("press", "keep"), default="press",
                        help="migrate: switch the instance to the Press theme (default) or keep its current theme")
    parser.add_argument("--backup", metavar="DIR", help="rollback: backup to restore (default: the latest)")
    parser.add_argument("--with-library", action="store_true",
                        help="rollback: also restore metadata.db from the backup")
    args = parser.parse_args()
    config_dir = os.path.abspath(args.config or default_config_dir())
    try:
        if args.command == "inspect":
            report(summary(config_dir))
            check_integrity(config_dir)
        elif args.command == "backup":
            check_integrity(config_dir)
            backup(config_dir)
        elif args.command == "migrate":
            migrate(config_dir, args.theme)
        elif args.command == "reset-theme":
            con = connect(os.path.join(config_dir, "app.db"), readonly=False)
            try:
                con.execute("UPDATE settings SET config_theme = 0 WHERE config_theme = ?", (PRESS_THEME_ID,))
                con.commit()
            finally:
                con.close()
            say("Theme reset to the standard theme")
        elif args.command == "rollback":
            backup_dir = args.backup or latest_backup(config_dir)
            say("Restoring {}".format(backup_dir))
            restore(config_dir, backup_dir, args.with_library)
    except MigrationError as error:
        say("\nERROR: {}".format(error))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
