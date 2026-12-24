#!/bin/sh
# records that a hook ran; $1 = label
cat > /tmp/dmbench-probes/harness-extension-points/out/hook-$1.json
printf "{}"
