-- Offline test for hammerspoon/break-timer.lua: the timing on made-up times,
-- then the running part against a stubbed hs.*, where a key or a broken
-- canvas must never raise into the Caps layer's event tap. No clock, no
-- screen; run with the system `lua`, not Hammerspoon.
--
-- Run: lua hammerspoon/tests/break-timer-test.lua
local pass, fail = 0, 0
local function assert_eq(desc, expected, actual)
  if expected == actual then
    pass = pass + 1
    print("ok   - " .. desc)
  else
    fail = fail + 1
    print(string.format("FAIL - %s (expected [%s], got [%s])", desc, tostring(expected), tostring(actual)))
  end
end

local here = (arg[0] or ""):match("^(.*)/[^/]+$") or "."
local B = dofile(here .. "/../break-timer.lua")
local WORK, BREAK = B.settings.work_secs, B.settings.break_secs

-- Ticks from the state's last one up to `to`, `step` apart; `seen` is what
-- each tick sees, idle 0 unless given (a function of the time, or a number).
local function run(s, to, seen, step)
  seen = seen or {}
  local showing
  local t = s.last
  while t < to do
    t = math.min(to, t + (step or 5))
    local idle = type(seen.idle) == "function" and seen.idle(t) or seen.idle or 0
    showing = B.tick(s, t, { idle = idle, locked = seen.locked, mic = seen.mic })
  end
  return showing
end
local function started()
  local s = B.new_state()
  B.tick(s, 0, { idle = 0 })
  return s
end
local function due()
  local s = started()
  run(s, WORK)
  return s
end

-- Due.
local s = started()
assert_eq("nothing shows before the time is up", false, run(s, WORK - 5))
assert_eq("a break is due after the work time", true, run(s, WORK))
assert_eq("...with the whole break left", BREAK, s.left)
assert_eq("...and it stays while the typing goes on", true, run(s, WORK + 3600, nil, 0.5))
assert_eq("...no second of it gone", BREAK, s.left)

-- Idle.
s = started()
run(s, 1000)
run(s, 1059, { idle = function(t) return t - 1000 end })
assert_eq("a pause under a minute changes nothing", WORK, s.due_at)
run(s, 1100, { idle = function(t) return t - 1000 end })
assert_eq("a minute idle is a break taken", 1100 + WORK, s.due_at)

-- The countdown.
s = due()
local t0 = WORK
run(s, t0 + 8, { idle = function(t) return t - t0 end }, 0.5)
assert_eq("hands off: the seconds count down", BREAK - 8, s.left)
run(s, t0 + 30, { idle = 0.3 }, 0.5)
assert_eq("typing: they stand still", BREAK - 8, s.left)
assert_eq("hands off again: not over before its time", true,
  run(s, t0 + 41.5, { idle = function(t) return t - t0 - 30 end }, 0.5))
assert_eq("...and over at zero", false, run(s, t0 + 42, { idle = function(t) return t - t0 - 30 end }, 0.5))
assert_eq("...the next one a full work time away", t0 + 42 + WORK, s.due_at)

-- Postpone and skip.
s = due()
for i = 1, 3 do
  local now = s.last
  B.postpone(s, now)
  assert_eq("postponed (" .. i .. "): gone for two minutes", false, run(s, now + 115))
  assert_eq("...then back", true, run(s, now + 120))
  assert_eq("...with the whole break left", BREAK, s.left)
end
local now = s.last
B.skip(s, now)
assert_eq("skipped: gone for the work time", false, run(s, now + WORK - 5))
assert_eq("...then back", true, run(s, now + WORK))
s = started()
B.postpone(s, 10)
B.skip(s, 10)
assert_eq("neither does anything while no break shows", WORK, s.due_at)

-- A call.
s = started()
run(s, WORK - 100)
assert_eq("a break due in a call is held back", false, run(s, WORK + 600, { mic = true }))
run(s, WORK + 900, { mic = true, idle = function(t) return t - WORK - 600 end })
assert_eq("...listening for minutes is no break", WORK, s.due_at)
local over = s.last
assert_eq("...nor does a moment's switch of microphone show it", false, run(s, over + 5, { idle = 305 }))
assert_eq("...it shows once the call is over", true, run(s, over + 10, { idle = 310 }))
assert_eq("a call starting takes a showing one away", false, run(s, over + 15, { mic = true }))
assert_eq("...and it is back after", true, run(s, over + 30))

-- Sleep and lock.
s = started()
run(s, 1500)
B.tick(s, 5100, { idle = 0 })
assert_eq("an hour asleep is a break taken", 5100 + WORK, s.due_at)
s = due()
assert_eq("...with the overlay up too", false, B.tick(s, WORK + 3600, { idle = 0 }))
s = started()
run(s, 1500)
run(s, 1530, { locked = true })
run(s, 1535)
assert_eq("a short lock changes nothing", WORK, s.due_at)
run(s, 1600, { locked = true })
assert_eq("a minute locked is a break, whatever moved the mouse", 1600 + WORK, s.due_at)

-- Reload.
s = started()
run(s, 1000)
s = B.new_state(s)
run(s, 1005)
assert_eq("a reload keeps the time already worked", WORK, s.due_at)
s = B.new_state({ due_at = "x", left = {}, last = 5 })
B.tick(s, 10, { idle = 0 })
assert_eq("a saved state that makes no sense starts afresh", 10 + WORK, s.due_at)
s = B.new_state({ due_at = 1e9, last = 0 })
B.tick(s, 1, { idle = 0 })
assert_eq("a clock set back cannot put the break out of reach", 1 + WORK, s.due_at)

-- ---------------------------------------------------------------------------
-- The running part.
-- ---------------------------------------------------------------------------
local clock, stored, pending, canvases, broken, mic = 0, nil, nil, {}, false, false
local function new_canvas()
  if broken then error("no canvas") end
  local c = { seconds = {}, bar = {}, shown = false }
  function c:appendElements() end
  function c:level() end
  function c:behavior() end
  function c:clickActivating(on) self.activating = on end
  function c:mouseCallback(fn) self.click = fn end
  function c:topLeft(p) self.at = p end
  function c:isShowing() return self.shown end
  function c:show() self.shown = true end
  function c:delete() self.deleted = true end
  canvases[#canvases + 1] = c
  return c
end
hs = {
  canvas = { new = new_canvas, windowLevels = { screenSaver = 1000 } },
  timer = {
    secondsSinceEpoch = function() return clock end,
    doAfter = function(secs, fn) pending = { secs = secs, fn = fn }; return pending end,
  },
  settings = {
    get = function() return stored end,
    set = function(_, v) stored = {}; for k, n in pairs(v) do stored[k] = n end end,
  },
  host = { idleTime = function() return 0 end },
  caffeinate = { sessionProperties = function() return {} end },
  audiodevice = { allInputDevices = function() return { { inUse = function() return mic end } } end },
  screen = { mainScreen = function() return { frame = function() return { x = 1000, y = 30, w = 2000, h = 900 } end } end },
  keycodes = { map = { d = 2, m = 46 } },
}
local function step(secs)
  clock = clock + secs
  local fn = pending.fn
  fn()
end
local D, M = hs.keycodes.map.d, hs.keycodes.map.m

clock = 1e6
stored = { due_at = clock + 10, last = clock - 5 }
B.start()
step(1)
assert_eq("a reload goes on from what was saved: nothing shows yet", 0, #canvases)
assert_eq("...and Caps + d is no one's", nil, B.keys[D])
assert_eq("...the next look seconds away", B.settings.tick_secs, pending.secs)
step(10)
assert_eq("the overlay shows when due", true, canvases[1] and canvases[1].shown)
assert_eq("...a click on it activating nothing", false, canvases[1].activating)
assert_eq("...in the middle of the focused window's screen", 1800, canvases[1].at.x)
assert_eq("...looking more often", B.settings.showing_tick_secs, pending.secs)
B.keys[D]()
assert_eq("Caps + d takes it away at once", true, canvases[1].deleted)
assert_eq("...with the keys", nil, next(B.keys))
assert_eq("...two minutes, saved", clock + 120, stored.due_at)
step(5)
pending.fn()
for _ = 1, 24 do step(5) end
assert_eq("...then it is back", true, canvases[2] and canvases[2].shown)
B.keys[M]()
assert_eq("Caps + m skips it for the work time", clock + WORK, stored.due_at)

stored = { due_at = clock, last = clock }
B.start()
step(1)
local tick = pending
canvases[3].click(canvases[3], "mouseUp", "skip")
pending.fn()
pending = tick
assert_eq("a click on skip skips", clock + WORK, stored.due_at)

stored = { due_at = clock, last = clock }
B.start()
mic = true
step(1)
assert_eq("nothing shows while a microphone is in use", 3, #canvases)
mic = false

stored = { due_at = clock, last = clock }
broken = true
B.start()
assert_eq("a canvas that fails raises nothing", true, pcall(step, 1))
assert_eq("...leaves no key taken", nil, next(B.keys))
assert_eq("...and the next look is still planned", B.settings.tick_secs, pending.secs)
broken = false
step(5)
B.keys[D]()
assert_eq("...which shows it", clock + 120, stored.due_at)
hs.screen.mainScreen = nil
stored = { due_at = clock, last = clock }
B.start()
step(1)
assert_eq("an error halfway takes the overlay away", true, canvases[#canvases].deleted)

print()
print(string.format("=== summary: %d passed, %d failed ===", pass, fail))
os.exit(fail == 0 and 0 or 1)
