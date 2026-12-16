# System configuration

Scripts and configs for Linux (Ubuntu/GNOME) system-level setup.

The laptop's own quirks, open items and dated checks, and the laptop-only
files here, are in `docs/machines/lenovo-ideapad.md`.

## General (any Linux desktop)

### GNOME settings

Touchpad, idle suspend on battery, input sources and keybindings are set by
`linux/gnome-shortcuts.sh` (idempotent); see `linux/README.md`.

### Power button (`logind.conf.override`)

Hold power button ~1 second to suspend. `HandlePowerKey=ignore` in logind
lets firmware handle it directly (avoids double-suspend quirks).

```bash
sudo mkdir -p /etc/systemd/logind.conf.d
sudo cp ~/dotfiles/system/logind.conf.override /etc/systemd/logind.conf.d/override.conf
sudo systemctl restart systemd-logind
```

### Hibernation (`hibernation-setup.sh`, `allow-hibernate.rules`, `upower-hibernate.conf`)

Hibernation is what lets a drained battery end without losing the session.
`upower-hibernate.conf` makes UPower hibernate at 5% when the machine is
awake: memory is written to disk and the machine powers off. Not hybrid sleep,
UPower's default at 2%, which suspends after writing the image: any wake from
that suspend drops the image, and UPower does not act a second time, so the
battery then runs flat. Without hibernation the action falls back to power-off.

```bash
sudo mkdir -p /etc/UPower/UPower.conf.d
sudo cp ~/dotfiles/system/upower-hibernate.conf /etc/UPower/UPower.conf.d/50-hibernate.conf
sudo systemctl restart upower
```

Stock Ubuntu leaves it unusable: the swap file is too small for a RAM image,
nothing tells the kernel where to resume from, and a polkit rule refuses it.
`sudo ~/dotfiles/system/hibernation-setup.sh` fixes all three and takes
effect at the next boot. The resume location is where `/swap.img` sits on
disk, so recreating or moving that file means running the script again.

Resuming asks for the disk password, as booting does, because the image is
inside the encrypted volume.

That covers draining while awake. Draining while suspended is covered by
`suspend-then-hibernate.conf` (install lines in the file), which turns every
suspend into suspend-then-hibernate, since GNOME only ever asks for a plain
suspend. On battery, systemd arms the battery's own alarm at 5% and hibernates
when it fires; on a charger nothing changes. Whether that alarm can wake a
machine from s2idle depends on its firmware: a suspended laptop that asks for
the disk password on waking says it did, and one found powered off says it
didn't. The fallback then is `HibernateDelaySec`, which wakes on a
timer instead. That needs `pm_trace` off, since it overwrites the RTC those
timers use; it is off.

A laptop left unattended on battery reaches that path by itself: GNOME
suspends it after an idle hour (`linux/gnome-shortcuts.sh`).

### Battery optimization

TLP handles most tuning automatically:

```bash
sudo apt install tlp
sudo systemctl enable --now tlp
```

Verify: `sudo tlp-stat -s` (enabled), `sudo tlp-stat -r` (wifi power saving on).

Charge capping on the Lenovo is `battery-limit.service`
(`docs/machines/lenovo-ideapad.md`).
For non-Lenovo laptops, use TLP thresholds instead:
`START_CHARGE_THRESH_BAT0=75` / `STOP_CHARGE_THRESH_BAT0=80` in `/etc/tlp.conf`
(if your hardware supports it — check `sudo tlp-stat -b`).

### Claude Code OOM kills and Ghostty tabs

Symptom: a Ghostty tab goes sluggish, then closes outright and takes its
scrollback with it. Always while agents are running.

Cause is Claude Code's memory, which grows with session length and with the
number of subagents — `fork` agents especially, since each inherits the
parent's whole context. On this 13 GiB machine it reaches 7-11 GB and gets
OOM-killed. Nothing else here has ever been; every victim in the journal is
Claude.

The tab dies as a side effect rather than directly. These are all *global*
kernel OOMs (`constraint=CONSTRAINT_NONE`), which kill a single chosen process,
and `memory.oom.group` is 0, so nothing else in the tab is touched. But Ghostty
runs each tab in its own transient systemd scope, and systemd's stock
`DefaultOOMPolicy=stop` then terminates that whole scope, shell included.

Why the victim is always something in a terminal: the GNOME session runs
launched apps at `oom_score_adj=200` and keeps `gnome-shell` and
`systemd --user` at 100, so Ghostty sits at 200 and **everything spawned in a
tab inherits it**. Neither Claude nor Ghostty sets it; it is session-wide
policy applying to anything started in a terminal. The kernel therefore prefers
a tab process over the browser regardless of which is actually larger.

**The trap: the memory cap manufactures oomd's kill trigger.** `MemoryHigh`
works BY forcing reclaim. Ubuntu's systemd-oomd kills on *pressure with reclaim
activity*. Ghostty opts every surface scope into oomd itself
(`ManagedOOMMemoryPressure=kill`, matching its docs' advice to "configure
something like systemd-oom"). So capping a tab creates exactly the condition
oomd hunts for — and an oomd kill SIGKILLs the **whole cgroup**, shell
included, which `DefaultOOMPolicy=continue` cannot save. Adding part 1 alone
trades a kernel kill that spares the tab for an oomd kill that destroys it.
This is not hypothetical, it happened. Parts 4 and 5 exist to close that path.

Five parts, all needed. Proven in the wild, so don't drop one: a kernel build's
`ld` was OOM-killed at 6.08 GB inside a Ghostty scope and the scope stayed
`ActiveState=active, Result=success`, where before it would have closed.


1. `linux-cgroup-memory-limit` in `ghostty/config` — 6 GiB per tab. This is
   `MemoryHigh`, a *soft* limit: a runaway tab gets throttled and reclaimed
   rather than killed, so it crawls instead of dragging the machine into swap.
2. `DefaultOOMPolicy=continue` here — if a process is OOM-killed anyway, the
   shell and scrollback survive and the tab just shows `killed`.
3. `!mem:<rss>` in the Claude Code status line (`claude/statusline.sh`), shown
   above 3 GiB — the cue to `/clear` or start a fresh session.
4. `user-service-oomd-off.conf` — drops Ubuntu's session-wide 50% oomd rule.
5. `oomd-no-pressure-kill.conf` — raises the per-scope limit Ghostty sets
   directly, which part 4 cannot reach.

Parts 4 and 5 are root-owned and cannot be symlinked, so they are copied:

```bash
sudo mkdir -p /etc/systemd/system/user@.service.d /etc/systemd/oomd.conf.d
sudo cp ~/dotfiles/system/user-service-oomd-off.conf \
        /etc/systemd/system/user@.service.d/oomd-off.conf
sudo cp ~/dotfiles/system/oomd-no-pressure-kill.conf \
        /etc/systemd/oomd.conf.d/no-pressure-kill.conf
sudo systemctl daemon-reload && sudo systemctl restart systemd-oomd
```

Do not restart `user@1000.service` to apply part 4 — that logs you out;
`daemon-reload` is enough for PID 1 to re-push the setting to oomd.

`continue` applies to every user unit, not only Ghostty: Ghostty exposes no
per-surface OOM policy, and the scope names are PID-based
(`app-ghostty-surface-transient-6451.scope`), so no drop-in can target them.
The cost is that a multi-process user service losing one process now limps on
instead of stopping cleanly — theoretical here, against a measured benefit.

`DefaultOOMPolicy` needs `systemctl --user daemon-reexec` (or a re-login), and
then applies to *every* scope, existing tabs included — Ghostty never sets
`OOMPolicy` itself, so the value resolves from the manager default at query
time rather than being stamped at scope creation.

`MemoryHigh` is the opposite: stamped at creation, from whatever config the
running Ghostty process loaded **at startup**. Editing `ghostty/config` and
opening a new tab is *not* enough — the new tab inherits the old config. Reload
with `ctrl+shift+,` first, then open a tab. Tabs already open keep `max` for
life.

```bash
systemctl --user show -p DefaultOOMPolicy                        # continue
cat /sys/fs/cgroup$(cut -d: -f3 /proc/$$/cgroup)/memory.high     # 6442450944
systemctl show user@1000.service -p ManagedOOMMemoryPressure     # auto
oomctl | grep -E 'Default Memory Pressure Limit|Pressure Limit'  # all 100.00%
```

`oomctl` is the one that matters: it shows what oomd actually monitors and at
what limit, rather than what the units claim.

If it recurs, start here:

```bash
journalctl -b --no-pager | grep -E 'Out of memory: Killed|ghostty-surface.*oom-kill'
```

The victim appears under its own process name — the native Claude binary's
`comm` is its version string (e.g. `2.1.232`), not `claude`, which is why the
status-line check keys on the largest-RSS ancestor instead of a name.

Three gotchas when reading that output:

- `journalctl -k` has under-reported these kills here (it missed six of seven).
  Grep the unfiltered journal instead.
- A `systemd-oomd invoked oom-killer` line does *not* mean oomd killed
  anything — it names whichever process's allocation happened to fail. A real
  oomd kill says `systemd-oomd killed some process(es) in this unit` and, in
  `systemd-oomd`'s own journal, `Killed <cgroup> due to memory pressure`.
- An oomd kill leaves **no failed unit and no kernel OOM line**, so the greps
  above miss it entirely. If a tab vanished and those come back empty, check
  `journalctl -u systemd-oomd` and `journalctl --user | grep oomd` before
  concluding nothing happened.

Corollary for heavy builds in a tab: the 6 GiB cap is per-tab, and everything
in the tab inherits `oom_score_adj=200`, so a big `make -j` is both memory-
capped and first in line to be killed. Build with low parallelism (`-j2` for a
kernel link, which alone wants ~6 GB) rather than one job per core.

### Note: avoid Toshy

[Toshy](https://github.com/RedBearAK/toshy) (Mac-style keybindings for Linux) conflicts
badly with Programmer Dvorak and custom keybindings — it remaps at a layer that
fights both the layout engine and personal shortcuts.
