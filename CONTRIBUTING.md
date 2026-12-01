# Contributing to StarBreakerVisual

StarBreakerVisual is a fork of the original StarBreaker toolkit. Contributions here can improve the desktop Asset Browser, 3D previews, printing workflow, installer, and documentation. If a problem also reproduces in the original toolkit, open an issue upstream and link it from any related issue here. [Original StarBreaker repository](https://github.com/diogotr7/StarBreaker)

## Report a bug or suggest a feature

Check the existing issues first. For a bug, include the app version, operating system, steps to reproduce, what you expected, and what happened. If it involves a game asset, include the Star Citizen channel and build if known, the asset name, and any relevant version, livery, model state, or loadout. Screenshots and short log excerpts can help. For a feature, describe the task you want to complete and where you get stuck. [StarBreakerVisual issues](https://github.com/CyberGumdrop/StarBreakerVisual/issues)

Refer to game assets by name or archive path. Keep `Data.p4k`, extracted game files, credentials, and private signing keys out of issues and pull requests. Use small synthetic fixtures in automated tests where possible.

## Run the desktop app locally

Install stable Rust, a current Node.js LTS release, and the native dependencies for your operating system. On Windows, these include the Visual Studio C++ build tools and WebView2. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

Fork StarBreakerVisual on GitHub, clone your fork, and run these commands from its root.

```sh
npm ci --prefix app
npm run tauri --prefix app -- dev
```

To test game assets, open `Data.p4k` from your own Star Citizen installation. Choose **Browse for Data.p4k** if the app doesn't find the archive. Blender is optional and is used for 3MF print preparation.

## Run checks and open a pull request

1. Create a branch from `main` for your change. See [AGENTS.md](AGENTS.md) for repository conventions and component-specific guidance.
2. Run the checks relevant to your change. Add a regression test when fixing a bug. For visual changes, exercise the affected viewer controls and include a screenshot if it helps show the result.
3. Push your branch to your fork and open a pull request targeting `main` in StarBreakerVisual. Describe the change, link any related issue, and list the checks you ran. For game-data changes, include the channel, build, and assets you verified. [StarBreakerVisual pull requests](https://github.com/CyberGumdrop/StarBreakerVisual/pulls)

Run these checks from the repository root.

```sh
npm run build --prefix app
node --test "app/src/lib/*.test.mjs"
cargo test --workspace --locked
```

For Rust iteration, use the debug profile. For a Windows installer or signed release build, follow the [app build and release instructions](README.md#build-the-windows-installer).

The repository uses the [MIT license](LICENSE). Preserve the existing copyright and attribution notices when reusing upstream code.
