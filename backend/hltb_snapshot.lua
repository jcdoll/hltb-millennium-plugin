local utils = require("hltb_utils")

local M = {}
local snapshot
local attempted_load = false

function M.lookup(app_id)
    if not attempted_load then
        attempted_load = true
        local ok, data = pcall(require, "hltb_snapshot_data")
        if ok then
            snapshot = data
        else
            require("logger"):info("Bundled HLTB snapshot could not load: " .. tostring(data))
        end
    end

    local game = snapshot and snapshot.games[tostring(app_id)]
    if not game then
        return nil
    end

    return {
        game_id = game[1],
        game_name = game[2],
        searched_name = game[2],
        comp_main = utils.seconds_to_hours(game[3] * 60),
        comp_plus = utils.seconds_to_hours(game[4] * 60),
        comp_100 = utils.seconds_to_hours(game[5] * 60),
        snapshot_date = snapshot.date,
        snapshot_version = snapshot.version,
    }
end

local CHANNEL = "https://devln737.github.io/hltb-for-steam-unofficial/data/v2/"
local MAX_PACKAGE_BYTES = 6 * 1024 * 1024

function M.download(path)
    if type(path) ~= "string" or #path > 96 then return "" end
    if path ~= "stable.json" and path ~= "stable.sig"
        and not path:match("^versions/%d%d%d%d%.%d%d%.%d%d%.%d+/manifest%.json$")
        and not path:match("^versions/%d%d%d%d%.%d%d%.%d%d%.%d+/snapshot%.pack$") then
        return ""
    end

    local http = require("http")
    if type(http.download) ~= "function" then return "" end
    local encoding = require("utils")
    local directory = require("millennium").get_install_path()
    local temporary = directory .. "/hltb-snapshot-" .. encoding.uuid() .. ".tmp"
    local response = http.download(CHANNEL .. path, temporary, {
        headers = { ["Cache-Control"] = "no-cache" },
        follow_redirects = false,
        timeout = 20,
    })

    local body
    if response and response.success and response.status == 200
        and response.bytes_written > 0 and response.bytes_written <= MAX_PACKAGE_BYTES then
        local file = io.open(temporary, "rb")
        if file then
            body = file:read(response.bytes_written)
            file:close()
        end
    end
    os.remove(temporary)
    if not body or #body ~= response.bytes_written then return "" end
    return require("json").encode({ hex = encoding.hex_encode(body) })
end

return M
