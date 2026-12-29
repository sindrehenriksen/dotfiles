-- What this nvim tells the desk surface about itself (desk.surface,
-- desk_editor) and the restart the desk asks for: what blocks one, what is
-- said and when, the view left for the shell, and the view put back.
-- Headless, against temp files; the terminal writes and the quit are stubs.
--
-- Run: nvim --headless -u nvim/tests/minimal_init.lua -l nvim/tests/desk-surface-test.lua
local surface = require("desk.surface")

local pass, fail = 0, 0
local function ok(desc)
	pass = pass + 1
	print("ok   - " .. desc)
end
local function bad(desc)
	fail = fail + 1
	print("FAIL - " .. desc)
end
local function assert_eq(desc, expected, actual)
	local e, a = vim.json.encode(expected), vim.json.encode(actual)
	if e == a then
		ok(desc)
	else
		bad(string.format("%s (expected %s, got %s)", desc, e, a))
	end
end

local sent = {}
surface.send = function(seq)
	sent[#sent + 1] = seq
end
surface.inside = function()
	return true
end
local quits = 0
surface.quit = function()
	quits = quits + 1
end

-- The desk_editor values said, decoded.
local function editor_said()
	local out = {}
	for _, seq in ipairs(sent) do
		local b64 = seq:match("^\027%]1337;SetUserVar=desk_editor=(.*)\007$")
		if b64 then
			local v = vim.base64.decode(b64)
			out[#out + 1] = v == "" and "" or vim.json.decode(v)
		end
	end
	return out
end

local root = vim.fn.tempname()
vim.fn.mkdir(root, "p")
local file = vim.fn.resolve(root) .. "/notes.md"
local lines = {}
for i = 1, 200 do
	lines[i] = "line " .. i
end
vim.fn.writefile(lines, file)

local function fresh()
	vim.cmd("silent! tabonly | silent! only")
	vim.cmd("silent! %bwipeout!")
	vim.cmd.edit(vim.fn.fnameescape(file))
	surface.reset({ reporting = true, shell = 4242 })
	sent = {}
	quits = 0
end

print("=== what blocks a restart ===")
fresh()
assert_eq("one window on a saved file in normal mode: nothing", vim.NIL, surface.block() or vim.NIL)
vim.api.nvim_buf_set_lines(0, 0, 1, false, { "changed" })
assert_eq("an unsaved change", "unsaved changes in notes.md", surface.block())
vim.cmd("silent! edit!")
vim.cmd("split")
assert_eq("a split", "more than one window", surface.block())
vim.cmd("only")
vim.cmd("tabnew " .. vim.fn.fnameescape(file))
assert_eq("a second tab", "more than one tab", surface.block())
vim.cmd("tabonly")
surface.review(true)
assert_eq("an open review", "a review is open", surface.block())
surface.review(false)
vim.cmd("enew")
assert_eq("on no file", "not on a file", surface.block())
fresh()
local float = vim.api.nvim_open_win(vim.api.nvim_create_buf(false, true), true, { relative = "editor", row = 1, col = 1, width = 10, height = 2 })
assert_eq("a float with the cursor", "a floating window has the cursor", surface.block())
vim.api.nvim_win_close(float, true)
assert_eq("the float gone: nothing", vim.NIL, surface.block() or vim.NIL)

print("=== what is said ===")
fresh()
surface.report_now()
local said = editor_said()
assert_eq("one desk_editor said", 1, #said)
local s = said[1]
assert_eq("...with this nvim's pid", vim.fn.getpid(), s.pid)
assert_eq("...the shell that starts it again", 4242, s.shell)
assert_eq("...where its config is", vim.fn.resolve(vim.fn.stdpath("config")), s.config)
assert_eq("...when it read it, in ms", true, type(s.loaded) == "number" and s.loaded > 1.7e12)
assert_eq("...and nothing blocking", nil, s.block)
surface.report_now()
assert_eq("said again only when it changes", 1, #editor_said())
vim.api.nvim_buf_set_lines(0, 0, 1, false, { "changed" })
surface.report_now()
assert_eq("an unsaved change is said", "unsaved changes in notes.md", editor_said()[2].block)
vim.cmd("silent! edit!")
surface.reset({ reporting = false, shell = 4242 })
surface.report_now()
assert_eq("outside the desk nothing is said", 0, #editor_said() - 2)

print("=== the restart ===")
local views = root .. "/views"
vim.env.DESK_EDITOR_RESTART_DIR = views
fresh()
surface.reset({ reporting = true, shell = nil })
surface.restart()
assert_eq("not started through the function: refused, said", "not started through the shell's nvim function", editor_said()[1].refused.why)
assert_eq("...and it stays", 0, quits)

fresh()
vim.api.nvim_buf_set_lines(0, 0, 1, false, { "changed" })
surface.restart()
assert_eq("with an unsaved change: refused at the last look", "unsaved changes in notes.md", editor_said()[1].refused.why)
assert_eq("...nothing left for the shell", 0, vim.fn.filereadable(views .. "/4242"))
vim.cmd("silent! edit!")

fresh()
vim.api.nvim_win_set_cursor(0, { 120, 3 })
vim.cmd("normal! zt")
local want = vim.fn.winsaveview()
surface.restart()
assert_eq("clean: it quits", 1, quits)
local left = vim.fn.readfile(views .. "/4242")
assert_eq("the shell's file holds this nvim's pid", tostring(vim.fn.getpid()), left[1])
local v = vim.json.decode(left[2])
assert_eq("...and the file", file, v.file)
assert_eq("...and the view: cursor line and top line", { want.lnum, want.topline, want.col }, { v.view.lnum, v.view.topline, v.view.col })
assert_eq("the directory is private", "rwx------", vim.fn.getfperm(views))
assert_eq("the file is private", "rw-------", vim.fn.getfperm(views .. "/4242"))
os.remove(views .. "/4242")

fresh()
vim.fn.setfperm(views, "rwxr-xr-x")
surface.restart()
assert_eq("a directory others can read: refused", views .. " is not private to this user", editor_said()[1].refused.why)
vim.fn.setfperm(views, "rwx------")

fresh()
surface.quit = function()
	error("E37: No write since last change")
end
surface.restart()
assert_eq("a quit that fails: refused, saying why", true, editor_said()[1].refused.why:match("^quitting failed") ~= nil)
assert_eq("...and the file for the shell taken back", 0, vim.fn.filereadable(views .. "/4242"))

print("=== the view put back ===")
vim.cmd("silent! %bwipeout!")
vim.cmd("enew")
surface.apply_view({ file = file, view = { lnum = 150, col = 2, topline = 140, leftcol = 0 } })
assert_eq("on the file", file, vim.api.nvim_buf_get_name(0))
assert_eq("at the line and column", { 150, 2 }, vim.api.nvim_win_get_cursor(0))
assert_eq("with the same top line", 140, vim.fn.line("w0"))
surface.apply_view({ file = root .. "/gone.md", view = { lnum = 3 } })
assert_eq("a file that is gone is not opened; the view still applies", { file, 3 }, { vim.api.nvim_buf_get_name(0), vim.fn.line(".") })

print("=== setup reads what the shell passed, and takes it out ===")
vim.env.DESK_SURFACE_ID = nil
vim.env.__DESK_EDITOR_SHELL = "777"
vim.env.__DESK_EDITOR_VIEW = vim.json.encode({ file = file, view = { lnum = 9 } })
surface.setup()
assert_eq("the shell's pid", 777, surface.state().shell)
assert_eq("gone from the environment", { vim.NIL, vim.NIL }, { vim.env.__DESK_EDITOR_SHELL or vim.NIL, vim.env.__DESK_EDITOR_VIEW or vim.NIL })

print("=== marked text is copied through the desk, and stays marked ===")
vim.cmd("enew!")
vim.api.nvim_buf_set_lines(0, 0, -1, false, { "buy røpe", "call", "" })
vim.fn.setreg('"', "kept")
local function copied(keys)
	sent = {}
	vim.api.nvim_win_set_cursor(0, { 1, 0 })
	vim.keymap.set("x", "<F2>", surface.copy_marked)
	vim.api.nvim_feedkeys(vim.keycode(keys .. "<F2>"), "x!", false)
	local mode = vim.fn.mode()
	vim.api.nvim_feedkeys(vim.keycode("<Esc>"), "x", false)
	return { vim.base64.decode((sent[#sent] or ""):match("^\027%]52;c;(.*)\027\\$") or ""), mode }
end
assert_eq("within a line", { "buy rø", "v" }, copied("v5l"))
assert_eq("backwards, over two lines", { "uy røpe\nc", "v" }, copied("jv0k0l"))
assert_eq("whole lines", { "buy røpe\ncall\n", "V" }, copied("Vj"))
assert_eq("no register changes", "kept", vim.fn.getreg('"'))

vim.fn.delete(root, "rf")
print(string.format("\n=== summary: %d passed, %d failed ===", pass, fail))
os.exit(fail == 0 and 0 or 1)
