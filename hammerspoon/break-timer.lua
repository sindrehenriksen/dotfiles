-- Break reminder: a short break after every stretch of use, shown in an
-- overlay that never takes the focus. Leaning back takes the break: the
-- seconds count down while keyboard and mouse are left alone and stand still
-- while they are used. The overlay stays until the break is taken, skipped
-- or postponed.
--
-- init.lua loads this file, and its Caps layer looks up M.keys. The timing
-- (M.tick and below) is told the time and the idle seconds rather than
-- reading them, so hammerspoon/tests/break-timer-test.lua needs no clock;
-- everything that touches hs.* comes after it.
local M = {}

M.settings = {
  work_secs = 30 * 60,
  break_secs = 20,
  postpone_secs = 2 * 60,
  rest_secs = 60,          -- idle, asleep or locked this long is a break taken
  still_secs = 1.5,        -- hands off this long before the seconds count
  after_call_secs = 10,    -- a call switching microphones is not over
  tick_secs = 5,           -- how often to look while nothing shows
  showing_tick_secs = 0.5,
  postpone_key = "d",      -- with Caps held, and only while the overlay shows
  skip_key = "m",
  title = "Time for a break!",
  message = "Rest your eyes. Stretch your legs. Breathe. Relax.",
  postpone_label = "delay 2 min",
  skip_label = "skip",
}

-- ---------------------------------------------------------------------------
-- Timing. The state is a flat table of numbers, so hs.settings can hold it:
--   due_at     when the next break is due
--   left       seconds of the break left; set only while the overlay shows
--   last       the previous tick
--   call_at    when the microphone was last seen in use
--   locked_at  since when the screen has been locked
-- ---------------------------------------------------------------------------
local STATE_FIELDS = { "due_at", "left", "last", "call_at", "locked_at" }

function M.new_state(saved)
  local s = {}
  if type(saved) == "table" then
    for _, k in ipairs(STATE_FIELDS) do
      if type(saved[k]) == "number" then s[k] = saved[k] end
    end
  end
  return s
end

local function next_break(s, at)
  s.due_at = at
  s.left = nil
end

-- `seen` is { idle = seconds, locked = bool, mic = bool }. True while the
-- overlay should show.
function M.tick(s, now, seen)
  local set = M.settings
  local passed = math.max(0, now - (s.last or now))
  s.last = now
  if seen.mic then s.call_at = now end
  s.locked_at = seen.locked and (s.locked_at or now) or nil

  -- Listening in a call is not a rest, however still the hands are.
  local since_call = s.call_at and math.max(0, now - s.call_at) or math.huge
  local rest = math.min(seen.idle, since_call)
  if s.locked_at then rest = math.max(rest, now - s.locked_at) end

  -- Asleep, no tick runs, and waking the machine has already ended the idle
  -- time by the first one after: a long gap between ticks is the sleep.
  if rest >= set.rest_secs or passed >= set.rest_secs then
    next_break(s, now + set.work_secs)
    return false
  end

  -- The upper bound is for a clock set back.
  s.due_at = math.min(s.due_at or math.huge, now + set.work_secs)
  if now < s.due_at or since_call < set.after_call_secs then
    s.left = nil
    return false
  end
  if not s.left then
    s.left = set.break_secs
    return true
  end
  -- Between two keystrokes the hands are idle too, only not this
  -- long. Once they are, the wait for it counts as well.
  if rest >= set.still_secs then
    s.left = s.left - (rest - passed < set.still_secs and rest or passed)
  end
  if s.left <= 0 then
    next_break(s, now + set.work_secs)
    return false
  end
  return true
end

function M.postpone(s, now)
  if s.left then next_break(s, now + M.settings.postpone_secs) end
end

function M.skip(s, now)
  if s.left then next_break(s, now + M.settings.work_secs) end
end

-- ---------------------------------------------------------------------------
-- The overlay: a canvas, so no window that could be focused. Colours as in
-- desk-surface/app/style.css.
-- ---------------------------------------------------------------------------
local WIDTH, HEIGHT, PAD, TOP_GAP = 400, 122, 18, 12
local BAR_WIDTH = WIDTH - 2 * PAD
local function hex(h) return { hex = h, alpha = 1 } end
local CARD, LINE, FG, DIM = hex("#22262c"), hex("#333a42"), hex("#e6e1d6"), hex("#8e949b")
local TYPING, STAGE, BUTTON = hex("#ebdbb2"), hex("#83a598"), hex("#2a2f36")

local function seconds_text(left) return tostring(math.ceil(left)) end
local function bar_frame(left)
  local done = 1 - left / M.settings.break_secs
  return { x = PAD, y = 68, w = BAR_WIDTH * math.max(0, math.min(1, done)), h = 3 }
end

function M.elements(left)
  local set = M.settings
  local function text(str, size, color, frame, more)
    local e = { type = "text", text = str, textSize = size, textColor = color, frame = frame }
    for k, v in pairs(more or {}) do e[k] = v end
    return e
  end
  local function box(frame, color, more)
    local e = { type = "rectangle", action = "fill", fillColor = color, frame = frame }
    for k, v in pairs(more or {}) do e[k] = v end
    return e
  end
  local round = { xRadius = 5, yRadius = 5 }
  local els = {
    box({ x = 0.5, y = 0.5, w = WIDTH - 1, h = HEIGHT - 1 }, CARD,
      { action = "strokeAndFill", strokeColor = LINE, strokeWidth = 1, roundedRectRadii = { xRadius = 10, yRadius = 10 } }),
    text(set.title, 15, FG, { x = PAD, y = 13, w = 300, h = 22 }, { textFont = ".AppleSystemUIFontBold" }),
    text(set.message, 13, DIM, { x = PAD, y = 36, w = 330, h = 20 }),
    text(seconds_text(left), 24, TYPING, { x = WIDTH - PAD - 50, y = 21, w = 50, h = 32 },
      { id = "seconds", textAlignment = "right" }),
    box({ x = PAD, y = 68, w = BAR_WIDTH, h = 3 }, LINE),
    box(bar_frame(left), STAGE, { id = "bar" }),
  }
  local function button(id, x, w, key, label)
    els[#els + 1] = box({ x = x, y = 83, w = w, h = 26 }, BUTTON, { id = id, trackMouseUp = true, roundedRectRadii = round })
    els[#els + 1] = text("Caps + " .. key, 12, FG, { x = x + 10, y = 88, w = 70, h = 18 }, { textFont = "Menlo" })
    els[#els + 1] = text(label, 12, DIM, { x = x + 78, y = 88, w = w - 82, h = 18 })
  end
  local half = (BAR_WIDTH - 8) / 2
  button("postpone", PAD, half, set.postpone_key, set.postpone_label)
  button("skip", PAD + half + 8, half, set.skip_key, set.skip_label)
  return els
end

function M.new_canvas(left)
  local c = hs.canvas.new({ x = 0, y = 0, w = WIDTH, h = HEIGHT })
  c:appendElements(table.unpack(M.elements(left)))
  return c
end

-- ---------------------------------------------------------------------------
-- Running it.
-- ---------------------------------------------------------------------------
local STATE_KEY = "breakTimer.state"
local state, canvas, timer, saved_at, last_error

-- What Caps + a key does now, by keycode: empty unless the overlay shows.
M.keys = {}

-- Any input: a call may not use the default one. A device that is input and
-- output in one also reads as in use while it only plays sound.
local function mic_in_use()
  for _, d in ipairs(hs.audiodevice.allInputDevices()) do
    if d:inUse() then return true end
  end
  return false
end

local function screen_locked()
  return (hs.caffeinate.sessionProperties() or {}).CGSSessionScreenIsLocked == true
end

local function save(now)
  saved_at = now
  hs.settings.set(STATE_KEY, state)
end

local function hide(fade)
  M.keys = {}
  if canvas then
    local c = canvas
    canvas = nil
    c:delete(fade)
  end
end

-- An error is caught here, since a key's runs inside the Caps layer's event
-- tap. The overlay goes with it, and each error is printed once.
local function guarded(fn)
  local ok, err = pcall(fn)
  if ok then return end
  pcall(hide, 0)
  if err ~= last_error then
    last_error = err
    print("break-timer: " .. tostring(err))
  end
end

local function press(change)
  guarded(function()
    local now = hs.timer.secondsSinceEpoch()
    change(state, now)
    hide(0.15)
    save(now)
  end)
end
local function postpone() press(M.postpone) end
local function skip() press(M.skip) end

local function show()
  if not canvas then
    canvas = M.new_canvas(state.left)
    canvas:level(hs.canvas.windowLevels.screenSaver)
    canvas:behavior({ "canJoinAllSpaces", "stationary", "fullScreenAuxiliary" })
    canvas:clickActivating(false)
    canvas:mouseCallback(function(_, _, id)
      -- After the callback, which is the canvas's own, since both delete it.
      hs.timer.doAfter(0, id == "skip" and skip or postpone)
    end)
  else
    canvas["seconds"].text = seconds_text(state.left)
    canvas["bar"].frame = bar_frame(state.left)
  end
  local f = hs.screen.mainScreen():frame() -- the focused window's screen
  canvas:topLeft({ x = f.x + (f.w - WIDTH) / 2, y = f.y + TOP_GAP })
  if not canvas:isShowing() then canvas:show(0.3) end
  M.keys = {
    [hs.keycodes.map[M.settings.postpone_key]] = postpone,
    [hs.keycodes.map[M.settings.skip_key]] = skip,
  }
end

local function update()
  local now = hs.timer.secondsSinceEpoch()
  local was_showing = state.left ~= nil
  local showing = M.tick(state, now, { idle = hs.host.idleTime(), locked = screen_locked(), mic = mic_in_use() })
  if showing then show() else hide(0.6) end
  if showing ~= was_showing or now - (saved_at or 0) >= M.settings.tick_secs then save(now) end
end

local function run()
  guarded(update)
  timer = hs.timer.doAfter(canvas and M.settings.showing_tick_secs or M.settings.tick_secs, run)
end

function M.start()
  state = M.new_state(hs.settings.get(STATE_KEY))
  timer = hs.timer.doAfter(1, run)
end

return M
