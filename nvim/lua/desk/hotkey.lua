-- the hotkey, on `gx` and `<leader>gx`. First, a link under the cursor
-- (a markdown link anywhere in its `[label](url)`, an autolink, a bare URL)
-- is followed as mdlink does, before any token is read: a catch-all session
-- pattern would otherwise take the `https` of a URL for a session name.
-- Otherwise acts on the token under the cursor (letters, digits, `_`, `-`):
--   - a url-handler token (e.g. a ticket key) opens its templated URL;
--   - a session-handler token that's a plain in-notes mention of a section
--     defined elsewhere in this same buffer is followed internally,
--     jumplist-safe, rather than treated as something to focus/resume;
--   - otherwise a session-handler token is resolved through the reader
--     (never a raw token passed to `claude`) and, live, is staged in the
--     desk surface when that hosts it, else focuses its
--     Ghostty tab by tty, or, not live, resumes it by id in its recorded
--     cwd; ambiguity or a failed focus is reported, never guessed past;
--   - no match at all: a message, nothing opened.
--
-- Every external step (the reader, focusing a tab, opening a tab, opening
-- a URL) goes through an injectable `deps` table so the decision logic
-- here is testable without a subprocess, Hammerspoon, or a real browser —
-- see nvim/tests/desk-hotkey-test.lua. The default deps (M.default_deps)
-- are the only part of this module that actually shells out, and they do
-- it async (vim.system with a callback, never :wait()): the hotkey must
-- never block typing.
local block = require("desk.block")
local tokens = require("desk.tokens")

local M = {}

-- The shared token-char class (desk.tokens.TOKEN_CHARS) — kept as its own
-- name here since this is the hotkey's own public constant, but defined in
-- one place so a fix to what counts as a token char (e.g. Unicode letters)
-- never has to land twice.
M.TOKEN_CHARS = tokens.TOKEN_CHARS

-- How long a default dep's subprocess may run before it is killed and
-- reported as failed. Above the tab helpers' own hs limit, so their own
-- message ("did not return within …") is what normally surfaces; this
-- catches a helper that hangs some other way.
M.SHELL_DEP_TIMEOUT_MS = 10000

--- The token containing 0-indexed byte column `col` in `line` (nvim
--- cursor convention), or nil if `col` doesn't sit on a token character.
--- Returns the token text plus its 0-indexed [start, finish] columns.
function M.token_under_cursor(line, col)
	local n = #line
	if col < 0 or col >= n then
		return nil
	end
	local function is_tok(i)
		return line:sub(i, i):match(M.TOKEN_CHARS) ~= nil
	end
	if not is_tok(col + 1) then
		return nil
	end
	local s, e = col + 1, col + 1
	while s > 1 and is_tok(s - 1) do
		s = s - 1
	end
	while e < n and is_tok(e + 1) do
		e = e + 1
	end
	return line:sub(s, e), s - 1, e - 1
end

--- `token` without the markdown emphasis around it (`**`, `__`, `*`, `_`)
--- or a trailing colon, as a session name written `**name:**` or
--- `__name__` has them. `*` and `:` are no token chars anyway; `_` is, so
--- this is what keeps `__name__` from reaching the reader as itself.
function M.clean_token(token)
	local t = token
	repeat
		local prev = t
		t = t:gsub("^[*_]+", ""):gsub("[*_]+$", ""):gsub(":+$", "")
	until t == prev
	return t
end

--- Whether `url` is something to hand the system opener: it has a scheme,
--- or a dot as a host or a file name does. A bare word is neither, and
--- `open` on one fails, or opens a file of that name.
M.openable = require("mdlink").openable

-- Strips a leading heading/list/checkbox marker, a best-effort local re-implementation for this one purpose — it
-- doesn't need desk.block's full block/section semantics, only "does this
-- line's own text start by naming this token".
local function line_names_token(line, token)
	local rest = line:gsub("^%s*#+%s*", "")
	rest = rest:gsub("^%s*[-*+]%s*%[[^%]]?%]%s*", "") -- "- [ ] " / "- [x] "
	rest = rest:gsub("^%s*[-*+]%s*", "")
	rest = rest:gsub("^[*_]+", "") -- "**name:**", "_name_"
	local head = rest:match("^(" .. M.TOKEN_CHARS .. "+)")
	return head ~= nil and M.clean_token(head) == token
end

--- The first (file-order) 1-indexed line whose own text names `token` as a
--- section head — i.e. `token` appears in the buffer as more than a
--- passing mention: the line heads a section (desk.block.is_heading), so a
--- bullet that merely opens with the name is no head. Deliberately not
--- "some OTHER line": with two sections both headed by the same session name, "other than the cursor's own
--- line" alternates depending on which one the cursor happens to be on,
--- so following always lands wherever the cursor WASN'T — pressing from
--- inside either section bounces to the other and back, forever. Always
--- resolving to the same (first) line instead makes M.run's own "already
--- in that block?" check (below) a stable function of the cursor's
--- position rather than of the last jump, which is what actually breaks
--- the ping-pong: from block two it goes to block one; from block one
--- there is nowhere left to jump, so it resolves externally instead.
function M.find_section_head_line(lines, token)
	for i, line in ipairs(lines) do
		if block.is_heading(lines, i) and line_names_token(line, token) then
			return i
		end
	end
	return nil
end

--- Whether `id` is shaped like a Claude Code session id (a UUID), the only
--- thing a resume command line may carry, as reopen-sessions.sh insists too.
function M.is_session_id(id)
	local h = "%x%x%x%x"
	return type(id) == "string" and id:match("^" .. h .. h .. "%-" .. h .. "%-" .. h .. "%-" .. h .. "%-" .. h .. h .. h .. "$") ~= nil
end

--- The command a resumed session's tab runs — built from the reader's own
--- resolved id, never from the raw cursor token.
function M.resume_command(session_id)
	return "claude --resume " .. session_id
end

--- The system's URL opener: `open` on macOS, `xdg-open` elsewhere.
M.URL_OPENER = vim.fn.has("mac") == 1 and "open" or "xdg-open"

--- The real dependencies: shells out to the reader (desk.reader),
--- desk-focus-tab.sh, desk-open-tab.sh, and M.URL_OPENER — each overridable
--- by an env var so an install can relocate them without a code change,
--- and so a test can point at a stub instead of a real one. Every call is
--- async.
function M.default_deps()
	local reader = require("desk.reader")

	local function shell_dep(env_var, default_cmd)
		return function(...)
			local args = { ... }
			local cb = args[#args]
			args[#args] = nil
			local v = vim.env[env_var]
			local cmd = (v and v ~= "") and v or default_cmd
			local argv = { cmd }
			for _, a in ipairs(args) do
				argv[#argv + 1] = a
			end
			vim.system(argv, { text = true, timeout = M.SHELL_DEP_TIMEOUT_MS }, function(res)
				vim.schedule(function()
					if res.code == 0 then
						cb(true, nil)
					elseif res.code == 124 and res.signal ~= 0 then
						cb(false, cmd .. " timed out")
					else
						cb(false, vim.trim((res.stdout or "") .. (res.stderr or "")))
					end
				end)
			end)
		end
	end

	return {
		notify = function(msg, level)
			vim.notify("desk: " .. msg, level or vim.log.levels.WARN)
		end,
		reader_resolve = function(token, cb)
			reader.resolve(token, cb)
		end,
		focus_tty = shell_dep("DESK_FOCUS_TAB_BIN", "desk-focus-tab.sh"),
		desk_show = M.desk_show,
		open_tab = shell_dep("DESK_OPEN_TAB_BIN", "desk-open-tab.sh"),
		open_url = shell_dep("DESK_OPEN_URL", M.URL_OPENER),
		follow_link = function(bufnr, win)
			return require("mdlink").follow_at(bufnr, win)
		end,
		fallback_urls = M.fallback_urls,
	}
end

--- The desk surface's `cli.mjs show --session <id>` (desk-surface/ in
--- this repo, found beside this file through its link, or
--- $DESK_SURFACE_CLI): `cb(true)` when the desk staged the session,
--- `cb(false)` when the desk does not host it or is not there (exit 3, or
--- no checkout or node), `cb(false, err)` when it hosts it and failed.
function M.desk_show(session_id, cb)
	local argv
	local cli = vim.env.DESK_SURFACE_CLI
	if cli and cli ~= "" then
		argv = { cli }
	else
		local here = vim.fn.resolve(debug.getinfo(1, "S").source:sub(2))
		local root = vim.fn.fnamemodify(here, ":h:h:h:h") .. "/desk-surface/cli.mjs"
		if vim.fn.filereadable(root) == 0 or vim.fn.executable("node") == 0 then
			return cb(false)
		end
		argv = { "node", root }
	end
	vim.list_extend(argv, { "show", "--session", session_id })
	vim.system(argv, { text = true, timeout = M.SHELL_DEP_TIMEOUT_MS }, function(res)
		vim.schedule(function()
			if res.code == 0 then
				cb(true)
			elseif res.code == 3 then
				cb(false)
			else
				cb(false, vim.trim((res.stdout or "") .. (res.stderr or "")))
			end
		end)
	end)
end

--- What plain gx would open at the cursor of `win` when it is no markdown
--- link: nvim's own candidates (a `www.` host), else the file name
--- under the cursor, as a dotted name such as `notes.md`. Read before anything async, while the
--- cursor is still where the key was pressed.
function M.fallback_urls(win)
	return vim.api.nvim_win_call(win, function()
		local ok, urls = pcall(vim.ui._get_urls)
		if not ok or type(urls) ~= "table" then
			urls = { vim.fn.expand("<cfile>") }
		end
		return urls
	end)
end

--- The hotkey's action, following the link or acting on the token, under the cursor in window `win`
--- (buffer `bufnr`), using `config.tokens` (desk.tokens shape) to classify
--- it and `deps` (desk.hotkey.default_deps() shape) to act. Never blocks:
--- every branch that reaches outside this buffer does so through an async
--- dep.
function M.run(bufnr, win, config, deps)
	deps = deps or {}
	local notify = deps.notify or function() end
	-- A link under the cursor wins over every token: `[label](url)`,
	-- `[label](#heading)`, `<url>` or a bare URL, followed as gx does.
	if (deps.follow_link or function()
		return false
	end)(bufnr, win) then
		return
	end
	-- Taken now, used only once the desk has found nothing: gx's reading can
	-- take more than the token (`<cfile>` of `TICKET-7.1` is the whole of it,
	-- openable), so a ticket template or a session must win over it.
	local fallback = (deps.fallback_urls or function()
		return {}
	end)(win)
	local function open_fallback()
		for _, url in ipairs(fallback) do
			if M.openable(url) then
				(deps.open_url or function(_, cb) cb(false, "no open_url dep") end)(url, function(ok, err)
					if not ok then
						notify("could not open " .. url .. (err and (": " .. err) or ""))
					end
				end)
				return true
			end
		end
		return false
	end
	local cursor = vim.api.nvim_win_get_cursor(win)
	local line_num, col = cursor[1], cursor[2]
	local line = vim.api.nvim_buf_get_lines(bufnr, line_num - 1, line_num, false)[1] or ""
	local token = M.token_under_cursor(line, col)
	token = token and M.clean_token(token)
	if not token or token == "" then
		if not open_fallback() then
			notify("no token under the cursor")
		end
		return
	end

	local classification = tokens.classify(token, tokens.tokens_from(config))

	if classification.kind == "url" then
		if not M.openable(classification.url) then
			notify("'" .. token .. "' is not a link or session")
			return
		end
		(deps.open_url or function(_, cb) cb(false, "no open_url dep") end)(classification.url, function(ok, err)
			if not ok then
				notify("could not open " .. classification.url .. (err and (": " .. err) or ""))
			end
		end)
		return
	end

	if classification.kind == "none" then
		if not open_fallback() then
			notify("no match for '" .. token .. "'")
		end
		return
	end

	-- session: a plain in-notes reference to a section defined elsewhere in
	-- this same buffer is followed internally — the ' mark is set first, so Ctrl-O returns to where the user was.
	-- "Elsewhere" means the cursor isn't already inside the block that
	-- section head starts (block.block_containing): jumping there from
	-- within it would be a self-jump, and with two sections sharing a head
	-- token would bounce between them (find_section_head_line). Not already there: jump
	-- to the section head. Already there: nowhere internal left to go, so
	-- fall through and resolve the token externally instead.
	local lines = vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)
	local head_line = M.find_section_head_line(lines, token)
	if head_line then
		local head_block_start = (block.block_containing(lines, head_line))
		local cursor_block_start = (block.block_containing(lines, line_num))
		if cursor_block_start ~= head_block_start then
			vim.api.nvim_win_call(win, function()
				vim.cmd("normal! m'")
			end)
			vim.api.nvim_win_set_cursor(win, { head_line, 0 })
			return
		end
	end

	-- classification.id: the pattern's own captured short id when it has
	-- one (desk.tokens.classify), the raw token otherwise — resolves
	-- against whatever the reader actually indexes by, not a decorated
	-- token some config wraps around it.
	(deps.reader_resolve or function(_, cb) cb(nil, {}) end)(classification.id or token, function(entry, candidates)
		if not entry then
			if candidates and #candidates > 0 then
				local names = {}
				for _, c in ipairs(candidates) do
					names[#names + 1] = c.id or c.name or "?"
				end
				notify("ambiguous session '" .. token .. "': " .. table.concat(names, ", "))
			elseif not open_fallback() then
				notify("no session named '" .. token .. "' found")
			end
			return
		end

		if entry.duplicate_pids then
			-- More than one pid file names this session id (session-status.sh's
			-- own duplicate_pids, the rule is to prefer the live one, but refuse
			-- rather than guess) — acting on either "live" or "not live" here
			-- would be a guess about which pid file is real; refuse outright
			-- rather than risk focusing or resuming the wrong process.
			notify("session '" .. token .. "' has more than one pid file recorded; refusing to act on it")
			return
		end

		if entry.live then
			local function focus_tab()
				if not entry.tty or entry.tty == "" then
					-- Live but no tty on record: never resume (that would risk a
					-- second process against the same live transcript).
					notify("session '" .. token .. "' is live but has no recorded tty; not resuming")
					return
				end
				(deps.focus_tty or function(_, cb) cb(false, "no focus_tty dep") end)(entry.tty, function(ok, err)
					if not ok then
						notify("could not focus the live session's tab" .. (err and (": " .. err) or ""))
					end
				end)
			end
			-- A session the desk surface hosts has no tab: the desk stages it
			-- and comes forward. Not the desk's (or no desk): its tab, as before.
			(deps.desk_show or function(_, cb) cb(false) end)(entry.id, function(shown, err)
				if shown then
					return
				elseif err then
					notify("could not show the session in the desk surface: " .. err)
				else
					focus_tab()
				end
			end)
		elseif not M.is_session_id(entry.id) then
			-- The id goes into a shell command line in the new tab.
			notify("session '" .. token .. "' has no valid session id on record; not resuming")
		else
			(deps.open_tab or function(_, _, _, cb) cb(false, "no open_tab dep") end)(
				M.resume_command(entry.id),
				entry.id,
				entry.cwd or "",
				function(ok, err)
					if not ok then
						notify("could not resume the session" .. (err and (": " .. err) or ""))
					end
				end
			)
		end
	end)
end

-- `gx` is the key; the leader form stays as the older spelling.
M.KEYMAPS = { "gx", "<leader>gx" }

-- The config each attached buffer's keys read, so a re-map after FileType
-- sees the current one.
local configs = {}

--- Attaches the hotkey to `bufnr` on M.KEYMAPS. The buffer-local `gx`
--- shadows mdlink's, which the hotkey subsumes by following links first.
--- The maps are set again after every FileType, since the markdown ftplugin
--- re-runs on `:e` and would put mdlink's `gx` back; only the autocmd is
--- guarded, so attaching twice registers it once.
function M.attach(bufnr, config)
	configs[bufnr] = config
	local function map()
		if not vim.api.nvim_buf_is_valid(bufnr) then
			return
		end
		for _, lhs in ipairs(M.KEYMAPS) do
			vim.keymap.set("n", lhs, function()
				M.run(bufnr, vim.api.nvim_get_current_win(), configs[bufnr], M.default_deps())
			end, { buffer = bufnr, desc = "Desk: follow the link, or act on the token, under the cursor" })
		end
	end
	map()
	if vim.b[bufnr].desk_hotkey_attached then
		return
	end
	vim.b[bufnr].desk_hotkey_attached = true
	vim.api.nvim_create_autocmd("FileType", {
		buffer = bufnr,
		callback = function()
			vim.schedule(map)
		end,
	})
end

return M
