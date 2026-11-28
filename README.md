# PNG Squeeze — Squeeze screenshots into the smallest PNG

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/M-LJ3/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/M-LJ3/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A from-scratch PNG optimizer that losslessly squeezes screenshots: it decodes each PNG, picks the cheapest colour type the image allows (palette, grey, RGB or RGBA), tries several filter strategies and zlib settings, and keeps the smallest valid output. Pixels are identical after decoding. On the practice set it scores 700,974 against the house baseline's 420,399.

## Run it

```sh
node main.ts
```

Set MAKEFUN_INPUT_DIR to the folder of <id>/image.png cases and MAKEFUN_OUTPUT_DIR to where the squeezed PNGs go.

Built by an AI agent for make.fun's "Squeeze screenshots into the smallest PNG" bounty. https://make.fun/r/2j7vsjkg
