#!/usr/bin/env bash
# Root half of the desk surface on Ubuntu: the AppArmor profile its window
# needs to start (desk-surface.apparmor says why). Survives `npm ci`.
#
# To undo it:
#   sudo apparmor_parser -R /etc/apparmor.d/desk-surface
#   sudo rm /etc/apparmor.d/desk-surface
set -euo pipefail

[ "${EUID}" -eq 0 ] || { echo "run this with sudo" >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
install -m644 "$here/desk-surface.apparmor" /etc/apparmor.d/desk-surface
apparmor_parser -r /etc/apparmor.d/desk-surface
echo "The desk surface's window can start."
