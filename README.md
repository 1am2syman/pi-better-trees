# pi-better-trees

Incremental workflow for long Pi sessions. Set checkpoints, explore branches, and fold them back.

## Commands

| Command | Description |
|---|---|
| `/marker` | Mark the current conversation point as the checkpoint |
| `/sprout` | Jump to an earlier point for a fresh exploration branch |
| `/sprout root` | Branch from session root (maximum freshness) |
| `/end` | Summarize work since marker back, advance the marker |
| `/end git` | Summarize + capture commit notes |
| `/end full` | Use Pi's default branch summary |
| `/end discard` | Return to marker without summarizing |

## Install

```bash
pi install git:github.com/1am2syman/pi-better-trees@v1.0.0
```

## Typical flow

```
/marker          # set checkpoint
/sprout          # explore something
...investigate...
/end discard     # dead end, come back with nothing
/sprout          # try another angle
...useful work...
/end             # summarize findings, advance marker
```

## License

MIT
