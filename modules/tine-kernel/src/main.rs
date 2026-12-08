//! 第一段验证：用 Tine 自己的 Rust 图引擎在一个进程里打开库，并测耗时。
//!
//! 用法：`tine-kernel <graph-dir> [--keep]`
//!
//! 输出只有计数和毫秒数，不打印任何笔记内容/页名（可安全分享）。
//! `--keep` 打开后停 5 秒再退出，便于外部观察进程内存。

use std::path::Path;
use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let root = match args.next() {
        Some(dir) => dir,
        None => {
            eprintln!("usage: tine-kernel <graph-dir> [--keep]");
            std::process::exit(2);
        }
    };
    let keep = args.any(|a| a == "--keep");

    let t0 = Instant::now();
    let opened = tine_store::Store::open(Path::new(&root), Default::default());
    let elapsed = t0.elapsed();
    match opened {
        Ok((store, meta, _config)) => {
            let ready = Instant::now();
            match store.whole_graph() {
                Ok(graph) => {
                    let ready_graph = ready.elapsed();
                    drop(graph);
                    println!(
                        "open ok: {} ms, whole_graph {} ms",
                        elapsed.as_millis(),
                        ready_graph.as_millis()
                    );
                }
                Err(error) => println!("open ok in {} ms, whole_graph failed: {:?}", elapsed.as_millis(), error),
            }
            println!("meta: {:?}", meta);
            if keep {
                std::thread::sleep(std::time::Duration::from_secs(5));
            }
        }
        Err(error) => {
            println!("open failed after {} ms: {}", elapsed.as_millis(), error);
            std::process::exit(1);
        }
    }
}
