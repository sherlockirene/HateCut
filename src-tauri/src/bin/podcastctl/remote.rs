use super::*;

pub(super) fn run(args: Args) -> Result<Value> {
    if args.subcommand == "cloudflare" {
        return podcast_desktop_lib::components::cloudflare::action(
            args.flags
                .get("--mode")
                .map(String::as_str)
                .unwrap_or("status"),
        );
    }
    if args.subcommand == "serve" {
        let path = Path::new(args.required("--project")?).to_owned();
        let lan = match args.flags.get("--mode").map(String::as_str) {
            None | Some("local" | "cloudflare") => false,
            Some("lan") => true,
            _ => {
                return Err(Error::new(
                    "INVALID_ARGUMENT",
                    "请选择 local、lan 或 cloudflare",
                ));
            }
        };
        let projects = args
            .flags
            .get("--input")
            .map(|_| args.input())
            .transpose()?
            .unwrap_or_default();
        return tauri::async_runtime::block_on(async move {
            use podcast_desktop_lib::remote::Server;
            let server = if args.flags.get("--mode").is_some_and(|m| m == "cloudflare") {
                if !path.is_file() {
                    return Err(Error::new("REMOTE_PROJECT", "请选择工程文件"));
                }
                Server::quick(path, projects, Default::default()).await?
            } else {
                let server = Server::start(path, lan).await?;
                server.authorize_projects(projects)?;
                server
            };
            println!(
                "{}",
                json!({"schemaVersion":1,"ok":true,"result":server.info()})
            );
            let _ = std::io::stdout().flush();
            server.wait_until_closed().await;
            Ok(Value::Null)
        });
    }
    Err(unknown_command())
}
