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
        // 运行扩展自带的 Node LSP。注意：Zed 启动 LSP 时 cwd = 项目根，不是扩展目录，
        // 所以必须用绝对路径——扩展自身目录通过 current_dir() 取得。
        let node = worktree
            .which("node")
            .ok_or_else(|| "未在 PATH 中找到 node，请先安装 Node.js".to_string())?;

        let ext_dir = std::env::current_dir()
            .map_err(|e| format!("获取扩展目录失败: {e}"))?;
        let server_js = ext_dir
            .join("server")
            .join("dist")
            .join("server.js");

        Ok(zed::Command {
            command: node,
            args: vec![
                server_js.to_string_lossy().into_owned(),
                "--stdio".to_string(),
            ],
            env: worktree.shell_env(),
        })
    }
}

zed::register_extension!(MybatisNavigator);
