-- Sourced by the nvim that edits a message in the desk (lib/message-server.mjs),
-- after the owner's own config, whose keys and settings stand. It edits this
-- text and nothing else. The file is saved as it is typed, so nothing is lost
-- however this ends. A quit keeps the edit, and `:q!` and `ZQ` drop it.
local buf = vim.api.nvim_get_current_buf()
local main = vim.api.nvim_get_current_win()
local path = vim.api.nvim_buf_get_name(buf)
local group = vim.api.nvim_create_augroup("desk_message", { clear = true })
local function on(events, callback, opts)
	vim.api.nvim_create_autocmd(events, vim.tbl_extend("force", { group = group, callback = callback }, opts or {}))
end

vim.o.swapfile = false
-- Written in place: a save by renaming would leave a moment with no file, and
-- the file being there is what says the message is being edited.
vim.o.backupcopy = "yes"
vim.bo[buf].modeline = false
vim.bo[buf].undofile = false
vim.bo[buf].textwidth = 0
vim.bo[buf].fixendofline = true
vim.wo.wrap = true
vim.wo.linebreak = true
vim.wo.breakindent = true
vim.wo.number = false
vim.wo.relativenumber = false
vim.wo.signcolumn = "no"
vim.wo.foldcolumn = "0"
vim.wo.foldenable = false
vim.wo.colorcolumn = ""
vim.wo.cursorline = false
vim.wo.conceallevel = 0
vim.wo.list = false
vim.opt.fillchars:append({ eob = " " })
vim.o.laststatus = 0
vim.o.showtabline = 0
vim.o.winbar = ""
vim.o.ruler = false
vim.o.showmode = true

-- Without the owner's save hooks: a formatter would rewrite the message.
local function save()
	if vim.api.nvim_buf_is_valid(buf) and vim.bo[buf].modified then
		vim.api.nvim_buf_call(buf, function()
			vim.cmd("silent! noautocmd write!")
		end)
	end
end
on({ "TextChanged", "TextChangedI", "TextChangedP", "InsertLeave" }, save, { buffer = buf })
on({ "QuitPre", "VimLeavePre" }, save)
-- The owner's own `:w` too, whatever name it gives.
on("BufWriteCmd", save, { buffer = buf })
on("BufFilePost", function()
	if vim.api.nvim_buf_get_name(buf) ~= path then
		vim.api.nvim_buf_set_name(buf, path)
	end
end, { buffer = buf })

-- Any other file fails to open here (E1513), and any other window goes again.
-- Not before nvim has started, or it splits the window to show the file. From
-- there, once in insert mode, it takes typing, and says so: nothing is typed
-- before that (lib/message-server.mjs). It says how many pastes are in the text
-- too: nvim lets keys typed after one overtake it, so they are not sent before.
local pastes = 0
local function ready()
	vim.fn.writefile({ tostring(pastes) }, path .. ".ready")
end
local paste = vim.paste
vim.paste = function(lines, phase)
	local ok, went = pcall(paste, lines, phase)
	if phase == -1 or phase == 3 or not ok or went == false then
		pastes = pastes + 1
		ready()
	end
	if not ok then
		error(went, 0)
	end
	return went
end
on("VimEnter", function()
	vim.schedule(function()
		pcall(function()
			vim.wo[main].winfixbuf = true
		end)
		if vim.api.nvim_get_mode().mode == "i" then
			ready()
		else
			on("InsertEnter", ready, { buffer = buf, once = true })
		end
	end)
end)
-- Ends it at once, with the process that draws it in the terminal: the window
-- waits to show the text, not for the config's own leave hooks.
local function finish()
	save()
	if vim.tbl_contains(vim.v.argv, "--embed") then
		vim.uv.kill(vim.uv.os_getppid(), "sigkill")
	end
	vim.uv.kill(vim.uv.os_getpid(), "sigkill")
end

local function alone()
	if not vim.api.nvim_win_is_valid(main) or not vim.api.nvim_buf_is_loaded(buf) then
		return finish()
	end
	for _, win in ipairs(vim.api.nvim_list_wins()) do
		local kind = vim.fn.win_gettype(win)
		if win ~= main and vim.api.nvim_win_get_config(win).relative == "" and kind ~= "command" and kind ~= "autocmd" then
			pcall(vim.api.nvim_win_close, win, true)
			vim.api.nvim_echo({ { "only the message is edited here", "WarningMsg" } }, false, {})
		end
	end
end
on({ "WinNew", "TabNewEntered", "WinClosed", "BufDelete", "BufUnload" }, function()
	vim.schedule(alone)
end)

-- Leaving without keeping it is said by a file (lib/messages-file.mjs): the
-- window then puts the edit where redo finds it, and the text before it back.
local function drop()
	save()
	vim.fn.writefile({}, path .. ".dropped")
end
-- One that closed something else left nothing.
local function keep()
	vim.fn.delete(path .. ".dropped")
end
on("CmdlineLeave", function()
	if vim.v.event.abort or vim.fn.getcmdtype() ~= ":" then
		return
	end
	keep()
	local ok, cmd = pcall(vim.api.nvim_parse_cmd, vim.fn.getcmdline(), {})
	if ok and (cmd.cmd == "cquit" or (cmd.bang and vim.tbl_contains({ "quit", "qall", "quitall" }, cmd.cmd))) then
		drop()
	end
end)
vim.keymap.set("n", "ZQ", function()
	drop()
	finish()
end, { buffer = buf })

-- The window asks for the end with a key, which comes after everything typed.
-- A paste waits in line behind keys, so the key's turn is taken there too and
-- nothing of one is cut. The signal is for when a key can't be taken. Which
-- of its two names the key has is up to the terminal's description.
for _, key in ipairs({ "<C-S-F12>", "<F48>" }) do
	vim.keymap.set({ "n", "i", "v", "s", "o", "c", "t" }, key, function()
		keep()
		vim.schedule(finish)
	end)
end
on("Signal", function()
	keep()
	finish()
end, { pattern = "SIGUSR1" })

-- A mail's To, Cc and Subject are marked.
local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
local first = 1
if path:match("%.txt$") then
	vim.fn.matchadd("Identifier", [[\v\c%<4l^(To|Cc|Subject):]])
	while lines[first] and lines[first] ~= "" do
		first = first + 1
	end
end

-- Typing starts where the text would go on: at its end, and in a mail before
-- the sign-off, a last few short lines with no sentence in them.
local last = #lines
while last > first and not lines[last]:match("%S") do
	last = last - 1
end
if path:match("%.txt$") then
	local at = last
	while at > first and lines[at]:match("%S") and #lines[at] <= 40 and not lines[at]:match("[.!?:]%s*$") do
		at = at - 1
	end
	if at < last and last - at <= 3 and not lines[at]:match("%S") then
		while at > first and not lines[at]:match("%S") do
			at = at - 1
		end
		last = at > first and at or last
	end
end
vim.api.nvim_win_set_cursor(main, { math.max(last, 1), 0 })
vim.cmd("startinsert!")
