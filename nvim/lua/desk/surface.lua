-- Tells the desk surface (desk-surface/, the window hosting this nvim in
-- one of its terminals) what only this nvim knows, and restarts itself when
-- the desk asks. Each word is a user variable, as iTerm2 and WezTerm take
-- one: OSC 1337 ; SetUserVar=<name>=<base64>, written to the terminal this
-- nvim runs in, which the desk reads off the pty (desk-surface/lib/editor.mjs).
-- An escape sequence needs no socket path in here, and is said only inside
-- the desk, which sets $DESK_SURFACE_ID for each terminal's shell; a
-- terminal that does not know it drops it.
--
-- desk_review: `open` while a review is open, `` once none is, `none` when
-- the desk's review key found nothing waiting. The notes' card takes the
-- whole card column while one is open (desk-surface/README.md, Keys).
--
-- desk_editor: JSON, said when it changes: this nvim's pid, when it read
-- its config and where that is, the shell that starts it again after a
-- restart (.shellrc's `nvim` function), and what stops a restart now
-- (unsaved changes, a mode other than normal, an open review, more windows
-- than a restart brings back); `` as it quits. The desk compares the
-- config's files with when it was read, and once one has changed and the
-- editor has been left alone it sends SIGUSR1: this nvim looks once more,
-- leaves its file and view for its shell (restart_dir()/<shell pid>) and
-- quits, and the function starts it again on them. One it refuses says
-- why, as `refused` in the same variable.
--
-- M.send and M.inside are what a test replaces.
local M = {}

M.VAR = "desk_review"
M.EDITOR_VAR = "desk_editor"

--- Inside the desk, with a terminal to write to.
function M.default_inside()
	return (vim.env.DESK_SURFACE_ID or "") ~= "" and #vim.api.nvim_list_uis() > 0
end
M.inside = M.default_inside

--- Writes `seq` to the terminal, as nvim's own OSC 52 clipboard does.
function M.default_send(seq)
	pcall(vim.api.nvim_chan_send, 2, seq)
end
M.send = M.default_send

local said = false -- what the desk was last told: a review is open
local leave_installed = false

--- The sequence that sets variable `name` (the review's by default) to
--- `value`.
function M.sequence(value, name)
	return "\027]1337;SetUserVar=" .. (name or M.VAR) .. "=" .. vim.base64.encode(value) .. "\007"
end

local function say(value, name)
	if M.inside() then
		M.send(M.sequence(value, name))
	end
end

local function now_ms()
	local s, us = vim.uv.gettimeofday()
	return s * 1000 + math.floor(us / 1000)
end

-- When this nvim read its config: the module loads from init.lua, before
-- the plugin specs, so a file changed while it starts counts as changed.
local loaded_at = now_ms()

local state = {
	reporting = false, -- inside the desk, so desk_editor is said
	shell = nil, -- the pid of the shell whose `nvim` function started it
	view = nil, -- the file and view a restart left for it
	said = nil, -- the desk_editor value last said
	refused = nil, -- the last restart refused: { at, why }
	scheduled = false,
}

--- Puts the text marked in visual mode on the clipboard and leaves it marked,
--- through the desk (OSC 52) rather than wl-copy, which takes the focus from
--- the window for a moment. No register changes.
function M.copy_marked()
	local mode = vim.fn.mode()
	local lines = vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), { type = mode })
	local text = table.concat(lines, "\n") .. (mode == "V" and "\n" or "")
	if text ~= "" and M.inside() then
		M.send("\027]52;c;" .. vim.base64.encode(text) .. "\027\\")
	end
end

--- Whether a review is open, said when it changes. A quitting nvim says
--- its review closed, since the desk would otherwise keep the column given
--- to it until it noticed the editor gone.
function M.review(open)
	open = open and true or false
	if open and not leave_installed then
		leave_installed = true
		vim.api.nvim_create_autocmd("VimLeavePre", {
			callback = function()
				M.review(false)
			end,
		})
	end
	if open == said then
		return
	end
	said = open
	say(open and "open" or "")
	M.report()
end

--- The review key found nothing waiting.
function M.nothing()
	say("none")
end

local MODES = {
	i = "in insert mode",
	R = "in replace mode",
	c = "on its command line",
	v = "in visual mode",
	V = "in visual mode",
	["\22"] = "in visual mode",
	s = "in select mode",
	S = "in select mode",
	["\19"] = "in select mode",
	t = "in a terminal",
	r = "waiting on a prompt",
	["!"] = "running a shell command",
}

local function tail(buf)
	local name = vim.api.nvim_buf_get_name(buf)
	return name == "" and "a new buffer" or vim.fn.fnamemodify(name, ":t")
end

--- What a restart now would lose, in a few words, or nil when it would
--- lose nothing: it brings back one window on one file at its view, and
--- what nvim keeps on disk (undo history, marks, registers).
function M.block()
	local mode = vim.api.nvim_get_mode()
	if mode.blocking then
		return "waiting on a prompt"
	end
	if mode.mode ~= "n" then
		return MODES[mode.mode:sub(1, 1)]
			or (mode.mode:sub(1, 2) == "no" and "in the middle of a command")
			or ("in mode " .. mode.mode)
	end
	if said then
		return "a review is open"
	end
	local ok, dm = pcall(require, "diskmerge")
	for _, buf in ipairs(vim.api.nvim_list_bufs()) do
		if vim.api.nvim_buf_is_loaded(buf) then
			local bt = vim.bo[buf].buftype
			if bt == "terminal" then
				return "a terminal is open in it"
			end
			if (bt == "" or bt == "acwrite") and vim.bo[buf].modified then
				return "unsaved changes in " .. tail(buf)
			end
			if ok and type(dm.conflict) == "function" and dm.conflict(buf) then
				return "a change on disk waits to be merged into " .. tail(buf)
			end
		end
	end
	if #vim.api.nvim_list_tabpages() > 1 then
		return "more than one tab"
	end
	local wins = 0
	for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
		if vim.api.nvim_win_get_config(win).relative == "" then
			wins = wins + 1
		end
	end
	if wins > 1 then
		return "more than one window"
	end
	if vim.api.nvim_win_get_config(0).relative ~= "" then
		return "a floating window has the cursor"
	end
	if vim.bo.buftype ~= "" or vim.api.nvim_buf_get_name(0) == "" then
		return "not on a file"
	end
	return nil
end

--- What desk_editor says now.
function M.state()
	return {
		pid = vim.fn.getpid(),
		shell = state.shell,
		loaded = loaded_at,
		config = vim.fn.resolve(vim.fn.stdpath("config")),
		block = M.block(),
		refused = state.refused,
	}
end

--- Says desk_editor now, when it has changed.
function M.report_now()
	if not state.reporting then
		return
	end
	local v = vim.json.encode(M.state())
	if v ~= state.said then
		state.said = v
		say(v, M.EDITOR_VAR)
	end
end

--- Says desk_editor once things settle: a mode change or a window closing
--- is said after it has happened.
function M.report()
	if state.scheduled or not state.reporting then
		return
	end
	state.scheduled = true
	vim.schedule(function()
		state.scheduled = false
		M.report_now()
	end)
end

--- Where a restart leaves the view for the shell to start nvim again
--- with: the expression .shellrc's __desk-editor-restart-view reads.
function M.restart_dir()
	return vim.env.DESK_EDITOR_RESTART_DIR or ((vim.env.XDG_RUNTIME_DIR or "/tmp") .. "/desk-editor-restart")
end

local function private_dir(dir)
	vim.fn.mkdir(dir, "p", tonumber("700", 8))
	local st = vim.uv.fs_stat(dir)
	if not st or st.type ~= "directory" then
		return false, dir .. " is not a directory"
	end
	if st.uid ~= vim.uv.getuid() or bit.band(st.mode, tonumber("077", 8)) ~= 0 then
		return false, dir .. " is not private to this user"
	end
	return true
end

local function refuse(why)
	state.refused = { at = now_ms(), why = why }
	M.report_now()
end

--- The desk's restart (SIGUSR1): a last look, then the file and view left
--- for the shell, then quit. Refused, it says why and stays.
function M.restart()
	if not state.shell then
		return refuse("not started through the shell's nvim function")
	end
	local why = M.block()
	if why then
		return refuse(why)
	end
	local dir = M.restart_dir()
	local ok, err = private_dir(dir)
	if not ok then
		return refuse(err)
	end
	local file = dir .. "/" .. state.shell
	local view = vim.json.encode({ file = vim.api.nvim_buf_get_name(0), view = vim.fn.winsaveview() })
	local fd = vim.uv.fs_open(file, "w", tonumber("600", 8))
	if not fd then
		return refuse("could not write " .. file)
	end
	vim.uv.fs_write(fd, vim.fn.getpid() .. "\n" .. view .. "\n")
	vim.uv.fs_close(fd)
	local quit, qerr = pcall(M.quit)
	if not quit then
		os.remove(file)
		refuse("quitting failed: " .. tostring(qerr))
	end
end

--- How the restart quits: everything is saved, so :qall ends it; what a
--- test replaces.
function M.default_quit()
	vim.cmd("qall")
end
M.quit = M.default_quit

--- Puts the view a restart left back: on its file, where the cursor and
--- the top line were.
function M.apply_view(v)
	if type(v) ~= "table" or type(v.view) ~= "table" then
		return
	end
	if type(v.file) == "string" and v.file ~= "" then
		local cur = vim.api.nvim_buf_get_name(0)
		if vim.fn.resolve(cur) ~= vim.fn.resolve(v.file) and vim.fn.filereadable(v.file) == 1 then
			pcall(vim.cmd.edit, vim.fn.fnameescape(v.file))
		end
	end
	pcall(vim.fn.winrestview, v.view)
end

--- Reads what .shellrc's `nvim` function passed in and takes it out of the
--- environment, so nothing this nvim starts inherits it; then, inside the
--- desk, reports and listens for the restart.
function M.setup()
	local shell = tonumber(vim.env.__DESK_EDITOR_SHELL or "")
	local view = vim.env.__DESK_EDITOR_VIEW
	vim.env.__DESK_EDITOR_SHELL = nil
	vim.env.__DESK_EDITOR_VIEW = nil
	state.shell = shell
	if view and view ~= "" then
		local ok, v = pcall(vim.json.decode, view)
		state.view = ok and v or nil
	end
	if (vim.env.DESK_SURFACE_ID or "") == "" then
		return
	end
	state.reporting = true
	-- Text marked with the mouse is copied, as the desk's other terminals do
	-- it. Linux only: the Mac's desk does not take OSC 52.
	if vim.fn.has("linux") == 1 then
		-- A drag's release, and a double, triple and quadruple click's.
		for _, key in ipairs({ "<LeftRelease>", "<2-LeftRelease>", "<3-LeftRelease>", "<4-LeftRelease>" }) do
			vim.keymap.set("x", key, function()
				M.copy_marked()
				return key
			end, { expr = true, desc = "Copy what the mouse marked" })
		end
	end
	local group = vim.api.nvim_create_augroup("desk_surface", { clear = true })
	vim.api.nvim_create_autocmd("VimEnter", {
		group = group,
		callback = function()
			if state.view then
				M.apply_view(state.view)
				state.view = nil
			end
			M.report()
		end,
	})
	vim.api.nvim_create_autocmd({
		"ModeChanged",
		"BufModifiedSet",
		"BufEnter",
		"BufDelete",
		"WinNew",
		"WinClosed",
		"TabNew",
		"TabClosed",
		"TermOpen",
		"TermClose",
	}, { group = group, callback = M.report })
	vim.api.nvim_create_autocmd("Signal", { group = group, pattern = "SIGUSR1", callback = M.restart })
	vim.api.nvim_create_autocmd("VimLeavePre", {
		group = group,
		callback = function()
			say("", M.EDITOR_VAR)
		end,
	})
end

--- For tests: forget what was said. `opts.shell` and `opts.reporting` set
--- what setup would have read.
function M.reset(opts)
	opts = opts or {}
	said = false
	state.reporting = opts.reporting == true
	state.shell = opts.shell
	state.view = nil
	state.said = nil
	state.refused = nil
	state.scheduled = false
end

return M
