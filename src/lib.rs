use zed_extension_api::{self as zed, LanguageServerId, Result};

struct MybatisNavigator;

impl zed::Extension for MybatisNavigator {
    fn new() -> Self {
        MybatisNavigator
    }

    fn language_server_command(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        // 运行扩展自带的 Node LSP（server/dist/server.js 随扩展一起分发，
        // language_server_command 执行时 cwd = 扩展自身目录，故用相对路径）。
        let node = worktree
            .which("node")
            .ok_or_else(|| "未在 PATH 中找到 node，请先安装 Node.js".to_string())?;

        Ok(zed::Command {
            command: node,
            args: vec![
                "server/dist/server.js".to_string(),
                "--stdio".to_string(),
            ],
            env: worktree.shell_env(),
        })
    }
}

zed::register_extension!(MybatisNavigator);
