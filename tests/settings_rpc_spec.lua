--[[
    Settings RPC Wrapper Tests

    Tests for GetSettings and SaveSettings in main.lua.
    Mocks the settings module to test RPC logic in isolation.

    Run with: busted tests/settings_rpc_spec.lua
]]

package.path = package.path .. ";backend/?.lua"

local json = require("dkjson")

-- Mock all dependencies that main.lua requires
package.loaded["json"] = json
package.loaded["logger"] = {
    info = function() end,
    error = function() end,
}
package.loaded["millennium"] = {
    version = function() return "test" end,
    ready = function() end,
    get_install_path = function() return "/mock/path" end,
}
package.loaded["http"] = {
    get = function() return nil, "No mock configured" end,
    request = function() return nil, "No mock configured" end,
}
package.loaded["hltb_endpoint_discovery"] = {
    BASE_URL = "https://howlongtobeat.com/",
    USER_AGENT = "test",
    REFERER_HEADER = "https://howlongtobeat.com/",
    TIMEOUT = 10,
    get_build_id = function() return "test" end,
}
package.loaded["hltb"] = {
    search_best_match = function() return nil end,
    fetch_game_by_id = function() return nil end,
    fetch_steam_import = function() return nil end,
}
package.loaded["steam"] = {
    get_game_name = function() return nil end,
}
package.loaded["steamhunters"] = {
    get_game_name = function() return nil end,
}
package.loaded["hltb_utils"] = {
    sanitize_game_name = function(n) return n end,
    calculate_similarity = function() return 0 end,
    seconds_to_hours = function(s) return s and s / 3600 or nil end,
}
package.loaded["game_ids"] = {}

-- Mock settings module (replaced per-test)
local mock_settings = {
    load = function() return {} end,
    save = function() return true end,
    merge_defaults = function(s) return s end,
}
package.loaded["settings"] = mock_settings

-- Mock cache module
package.loaded["cache"] = {
    load = function() end,
    get = function() return nil end,
    set = function() end,
    clear = function() end,
    clear_id_cache = function() end,
    stats = function() return { count = 0, oldestTimestamp = nil } end,
    id_cache_stats = function() return { count = 0, steamUserId = nil, ageSeconds = nil } end,
    get_hltb_id = function() return nil end,
    set_id_mappings = function() end,
    is_id_cache_valid = function() return false end,
}

-- Load main module (this defines GetSettings/SaveSettings as globals)
package.loaded["main"] = nil
local main = require("main")

describe("GetSettings RPC", function()
    it("returns settings as JSON on success", function()
        mock_settings.load = function()
            return { showInLibrary = true, showInStore = false }
        end

        local result_json = main.GetSettings()
        local result = json.decode(result_json)
        assert.is_true(result.success)
        assert.equals(true, result.data.showInLibrary)
        assert.equals(false, result.data.showInStore)
    end)

    it("returns error JSON when load throws", function()
        mock_settings.load = function()
            error("disk read error")
        end

        local result_json = main.GetSettings()
        local result = json.decode(result_json)
        assert.is_false(result.success)
        assert.is_not_nil(result.error)
        assert.matches("disk read error", result.error)
    end)
end)

describe("SaveSettings RPC", function()
    it("returns success for valid JSON input", function()
        local saved_data
        mock_settings.merge_defaults = function(s) return s end
        mock_settings.save = function(s)
            saved_data = s
            return true
        end

        local input = json.encode({ showInLibrary = false, showInStore = true })
        local result_json = main.SaveSettings(input)
        local result = json.decode(result_json)
        assert.is_true(result.success)
        assert.equals(false, saved_data.showInLibrary)
        assert.equals(true, saved_data.showInStore)
    end)

    it("returns error for non-table JSON input", function()
        local result_json = main.SaveSettings('"just a string"')
        local result = json.decode(result_json)
        assert.is_false(result.success)
        assert.equals("Invalid settings", result.error)
    end)

    it("returns error when save fails", function()
        mock_settings.merge_defaults = function(s) return s end
        mock_settings.save = function() return false end

        local input = json.encode({ showInLibrary = true })
        local result_json = main.SaveSettings(input)
        local result = json.decode(result_json)
        assert.is_false(result.success)
        assert.equals("Failed to write settings file", result.error)
    end)

    it("returns error JSON when input is invalid JSON", function()
        local result_json = main.SaveSettings("not json{{{")
        local result = json.decode(result_json)
        assert.is_false(result.success)
        assert.is_not_nil(result.error)
    end)
end)


describe("GetHltbData RPC", function()
    it("keeps cached times when a background refresh fails", function()
        local hltb = package.loaded["hltb"]
        local cache = package.loaded["cache"]
        local logger = package.loaded["logger"]
        local original_error = logger.error
        local errors = {}
        logger.error = function(_, message) table.insert(errors, message) end
        finally(function() logger.error = original_error end)

        local cached_data = { game_id = 123, comp_main = 5 }
        local original_search, original_get, original_set = hltb.search_best_match, cache.get, cache.set
        finally(function()
            hltb.search_best_match, cache.get, cache.set = original_search, original_get, original_set
        end)

        hltb.search_best_match = function() return nil, "endpoint discovery failed" end
        cache.get = function() return { data = cached_data }, true end
        cache.set = function(_, data) cached_data = data end

        local refresh = json.decode(main.GetHltbData(456, "Test Game", true))
        assert.is_false(refresh.success)
        assert.equals("endpoint discovery failed", refresh.error)

        local cached = json.decode(main.GetHltbData(456, "Test Game"))
        assert.is_true(cached.fromCache)
        assert.equals(123, cached.data.game_id)
        assert.equals(5, cached.data.comp_main)
        assert.equals(0, #errors)
    end)
end)


describe("HLTB snapshot fallback", function()
    it("returns snapshot data without writing it to the live cache", function()
        local hltb = package.loaded["hltb"]
        local snapshot = require("hltb_snapshot")
        local cache = package.loaded["cache"]
        local logger = package.loaded["logger"]
        local original_info, original_error = logger.info, logger.error
        local info, errors = {}, {}
        logger.info = function(_, message) table.insert(info, message) end
        logger.error = function(_, message) table.insert(errors, message) end
        finally(function()
            logger.info, logger.error = original_info, original_error
        end)

        local original_search, original_lookup, original_set = hltb.search_best_match, snapshot.lookup, cache.set
        finally(function()
            hltb.search_best_match, snapshot.lookup, cache.set = original_search, original_lookup, original_set
        end)
        hltb.search_best_match = function() return nil, "endpoint discovery failed" end
        snapshot.lookup = function(app_id)
            if app_id == 553850 then
                return { game_id = 129232, comp_main = 31.7, snapshot_date = "2026-12-09" }
            end
        end
        cache.set = function() error("Snapshot data must not be cached as live data") end

        local result = json.decode(main.GetHltbData(553850, "Helldivers 2"))
        assert.is_true(result.success)
        assert.equals(129232, result.data.game_id)
        assert.equals(31.7, result.data.comp_main)
        assert.equals("2026-12-09", result.data.snapshot_date)
        assert.equals(0, #errors)

        local missing = json.decode(main.GetHltbData(999, "Missing Game"))
        assert.is_false(missing.success)
        assert.equals("endpoint discovery failed", missing.error)
        assert.equals(0, #errors)
        assert.equals("Live fetch failed, no fallback times available: endpoint discovery failed", info[#info])

        hltb.search_best_match = function() error("Unexpected failure") end
        local unexpected = json.decode(main.GetHltbData(999, "Missing Game"))
        assert.is_false(unexpected.success)
        assert.equals(1, #errors)
        assert.matches("Unexpected failure", errors[1])
    end)
end)

describe("DownloadHltbSnapshot RPC", function()
    it("only downloads snapshot paths and preserves binary bytes", function()
        local http = package.loaded["http"]
        local millennium = package.loaded["millennium"]
        local original_download, original_install_path = http.download, millennium.get_install_path
        local original_encoding = package.loaded["utils"]
        local base = os.tmpname()
        os.remove(base)
        local file_path = base .. "/hltb-snapshot-test.tmp"
        local binary = "a\0\255b"
        local requests = 0

        finally(function()
            http.download, millennium.get_install_path = original_download, original_install_path
            package.loaded["utils"] = original_encoding
        end)

        millennium.get_install_path = function() return base end
        package.loaded["utils"] = {
            uuid = function() return "test" end,
            hex_encode = function(value)
                assert.equals(binary, value)
                return "6100ff62"
            end,
        }
        local original_open, original_remove = io.open, os.remove
        finally(function()
            io.open, os.remove = original_open, original_remove
        end)

        http.download = function(url, path, options)
            requests = requests + 1
            assert.equals("https://devln737.github.io/hltb-for-steam-unofficial/data/v2/versions/2026.12.09.7501/snapshot.pack", url)
            assert.equals(file_path, path)
            assert.is_false(options.follow_redirects)
            return { success = true, status = 200, bytes_written = #binary }
        end
        io.open = function(path, mode)
            assert.equals(file_path, path)
            assert.equals("rb", mode)
            return {
                read = function(_, length) return binary:sub(1, length) end,
                close = function() end,
            }
        end
        local removed
        os.remove = function(path) removed = path end

        assert.equals("", main.DownloadHltbSnapshot("https://example.com/data"))
        assert.equals("", main.DownloadHltbSnapshot("../stable.json"))
        assert.equals(0, requests)
        assert.equals("6100ff62", json.decode(main.DownloadHltbSnapshot("versions/2026.12.09.7501/snapshot.pack")).hex)
        assert.equals(1, requests)
        assert.equals(file_path, removed)
    end)
end)

describe("Manual HLTB overrides", function()
    it("uses the manual ID ahead of cached and imported IDs and filters fallback results", function()
        local hltb = package.loaded["hltb"]
        local snapshot = require("hltb_snapshot")
        local cache = package.loaded["cache"]
        local mappings = package.loaded["game_ids"]
        local original_fetch, original_search = hltb.fetch_game_by_id, hltb.search_best_match
        local original_lookup, original_get, original_id = snapshot.lookup, cache.get, cache.get_hltb_id
        finally(function()
            mappings[123] = nil
            hltb.fetch_game_by_id, hltb.search_best_match = original_fetch, original_search
            snapshot.lookup, cache.get, cache.get_hltb_id = original_lookup, original_get, original_id
        end)

        mappings[123] = 456
        cache.get = function() return { data = { game_id = 789 } }, false end
        local looked_up
        cache.get_hltb_id = function() looked_up = "Steam import" end
        hltb.search_best_match = function() looked_up = "name search" end
        hltb.fetch_game_by_id = function(id)
            looked_up = id
            return { game_id = id, game_name = "Manual Match" }
        end
        local live = json.decode(main.GetHltbData(123, "Test"))
        assert.is_true(live.success)
        assert.equals(456, looked_up)
        assert.equals(456, live.data.game_id)

        hltb.fetch_game_by_id = function() return nil, "Upstream unavailable" end
        snapshot.lookup = function() return { game_id = 789 } end
        local mismatch = json.decode(main.GetHltbData(123, "Test"))
        assert.is_false(mismatch.success)
        assert.equals(456, mismatch.manualId)

        snapshot.lookup = function() return { game_id = 456, comp_main = 12 } end
        local fallback = json.decode(main.GetHltbData(123, "Test"))
        assert.is_true(fallback.success)
        assert.equals(456, fallback.data.game_id)
        assert.equals(456, fallback.manualId)
        assert.equals(12, fallback.data.comp_main)

        cache.get = function() return { data = { game_id = 456, comp_main = 5 } }, false end
        local cached = json.decode(main.GetHltbData(123, "Test"))
        assert.is_true(cached.fromCache)
        assert.equals(5, cached.data.comp_main)
        assert.equals(456, looked_up)
    end)
end)
