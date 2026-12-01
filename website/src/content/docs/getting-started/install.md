---
title: Install
description: Install StarBreakerVisual and open your Star Citizen archive.
---

On Windows, download the `*-setup.exe`, run it, and launch **StarBreakerVisual**
from the Start menu. Open your Star Citizen archive using **Browse for Data.p4k**
if the app doesn't find it automatically. [StarBreakerVisual releases](https://github.com/CyberGumdrop/StarBreakerVisual/releases/latest)

The release workflow also builds a Linux AppImage and archives of the
`starbreaker` command-line tool for Windows and Linux. Unpack the CLI archive
if you want to run the commands in this guide.

## Requirements

- Windows 10 / 11, or Linux x86_64
- A legitimate Star Citizen install (you need your own `Data.p4k`)

The CLI searches the standard RSI install locations, including the LUG
Wine/Proton prefix under `~/Games/star-citizen` on Linux. Use `--p4k` on
commands that accept it to select a different archive.

## Verifying the install

Open a terminal in the unpacked folder and run:

```bash
starbreaker --help
```

You should see the list of available commands. If not, check that you are
running it from the directory that contains `starbreaker` (`starbreaker.exe`
on Windows).
