#!/bin/sh
R=/tmp/dmbench-probes/harness-extension-points
cd $R/project-plain
claude -p "Call the dmbench_ping tool and the dmbench_ask tool once each. Use your dmbench-shared-skill to get the probe word. Then reply on one line with: both tool results verbatim, the probe word, and the bundle instruction codeword." \
  --model haiku --no-session-persistence --output-format stream-json --verbose \
  --mcp-config $R/mcp.json --strict-mcp-config \
  --plugin-dir $R/bundle \
  --settings $R/claude-settings.json \
  --append-system-prompt-file $R/bundle/AGENTS.md \
  --allowedTools "mcp__dmbench__dmbench_ping" "mcp__dmbench__dmbench_ask" "Skill" \
  > $R/out/claude-cli.jsonl 2> $R/out/claude-cli.stderr
