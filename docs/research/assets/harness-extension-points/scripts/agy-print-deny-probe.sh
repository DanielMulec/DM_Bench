#!/bin/sh
R=/tmp/dmbench-probes/harness-extension-points
cd $R/project-plain
agy -p "Do you have a tool from an MCP server that is called dmbench_ping? If yes, call it. If you have a skill dmbench-shared-skill, read it to get the probe word. Reply on one line: ping=<result>, word=<probe word>, codeword=<bundle instruction codeword from your rules>. Write NONE for anything you do not have. Do not search the file system." \
  --no-server --model gemini-helium-low --add-dir $R/bundle \
  --settings '{"permissions":{"deny":["mcp(*)"]}}' \
  --output-format stream-json > $R/out/agy-print-deny.jsonl 2> $R/out/agy-print-deny.stderr
