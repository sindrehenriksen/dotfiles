-- Tells the desk surface (desk-surface/, the window hosting this nvim in
-- one of its terminals) whether a review is open, so the notes' card can
-- take the whole card column while one is (desk-surface/README.md, Keys).
-- The word is a user variable, as iTerm2 and WezTerm take one: OSC 1337 ;
-- SetUserVar=desk_review=<base64>, written to the terminal this nvim runs
-- in, which the desk reads off the pty (desk-surface/lib/editor.mjs,
-- reviewVar). An escape sequence needs no socket path in here, and is said
-- only inside the desk, which sets $DESK_SURFACE_ID for each terminal's
-- shell; a terminal that does not know it drops it.
--
-- `open` while a review is open, `` once none is, `none` when the desk's
-- review key found nothing waiting. M.send and M.inside are what a test
-- replaces.
local M = {}

M.VAR = "desk_review"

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

--- The sequence that sets the variable to `value`.
function M.sequence(value)
	return "\027]1337;SetUserVar=" .. M.VAR .. "=" .. vim.base64.encode(value) .. "\007"
end

local function say(value)
	if M.inside() then
		M.send(M.sequence(value))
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
end

--- The review key found nothing waiting.
function M.nothing()
	say("none")
end

--- For tests: forget what was said.
function M.reset()
	said = false
end

return M
