local slot = assert(vim.env.TERMINAL_NVIM_SLOT)
vim.env.TERMINAL_NVIM_SLOT = nil

vim.api.nvim_create_autocmd('UIEnter', {
    once = true,
    callback = function()
        local request = assert(io.open(slot .. '/file', 'r'))
        local file = request:read('*a')
        request:close()
        if file ~= '' then
            vim.schedule(function()
                vim.cmd('args ' .. vim.fn.fnameescape(file))
            end)
        end
    end,
})

vim.api.nvim_create_autocmd('VimEnter', {
    once = true,
    callback = function()
        vim.schedule(function()
            for _, lang in ipairs({'markdown', 'markdown_inline', 'lua'}) do
                if vim.treesitter.language.add(lang) then
                    vim.treesitter.query.get(lang, 'injections')
                    vim.treesitter.query.get(lang, 'highlights')
                end
            end
            assert(vim.uv.kill(vim.fn.getpid(), 'sigstop'))
        end)
    end,
})
